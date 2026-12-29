import { isLoginActive } from "src/helpers/active-login";
import { HttpService } from "@nestjs/axios";
import type { SolidCoreSetting } from "src/services/settings/default-settings-provider.service";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { JwtService } from "@nestjs/jwt";
import { InjectDataSource } from "@nestjs/typeorm";
import { isEmpty, isNotEmpty } from "class-validator";
import { randomInt, randomUUID } from "crypto";
import { ERROR_MESSAGES } from "src/constants/error-messages";
import { SUCCESS_MESSAGES } from "src/constants/success-messages";
import { CreateUserDto } from "src/dtos/create-user.dto";
import { MailFactory } from "src/factories/mail.factory";
import { UserRepository } from "src/repository/user.repository";
import { DataSource, DeepPartial, FindOptionsWhere, Repository } from "typeorm";
import { v4 as uuidv4 } from "uuid";
import {
  ForgotPasswordSendVerificationTokenOn,
  PasswordlessLoginValidateWhatSources,
  PasswordlessRegistrationValidateWhatSources,
} from "../constants";
import { ChangePasswordDto } from "../dtos/change-password.dto";
import { ConfirmForgotPasswordDto } from "../dtos/confirm-forgot-password.dto";
import { InitiateForgotPasswordDto } from "../dtos/initiate-forgot-password.dto";
import { OTPConfirmOTPDto } from "../dtos/otp-confirm-otp.dto";
import { OTPSignInDto } from "../dtos/otp-sign-in.dto";
import { OTPSignUpDto } from "../dtos/otp-sign-up.dto";
import { RefreshTokenDto } from "../dtos/refresh-token.dto";
import { SignInDto } from "../dtos/sign-in.dto";
import { SignUpDto } from "../dtos/sign-up.dto";
import { SignupIntent } from "../enums/signup-intent.enum";
import { User } from "../entities/user.entity";
import {
  EventDetails,
  EventType,
  ILoginExtensionContext,
  ILoginExtensionProvider,
  LoginExtensionChannel,
} from "../interfaces";
import { ActiveUserData } from "../interfaces/active-user-data.interface";
import { SolidRegistry } from "../helpers/solid-registry";
import { ActiveSessionStorageService } from "./active-session-storage.service";
import { AccessTokenDenylistService } from "./access-token-denylist.service";
import { HashingService } from "./hashing.service";
import {
  InvalidatedRefreshTokenError,
  RefreshTokenIdsStorageService,
} from "./refresh-token-ids-storage.service";
import { SsoCodeStorageService } from "./sso-code-storage.service";
import { RoleMetadataService } from "./role-metadata.service";
import { SettingService } from "./setting.service";
import { UserActivityHistoryService } from "./user-activity-history.service";
import { MetadataValidationService } from "./metadata-validation.service";
import { UserService } from "./user.service";
import { SmsFactory } from "src/factories/sms.factory";
import { WhatsAppFactory } from "src/factories/whatsapp.factory";

enum LoginProvider {
  LOCAL = "local",
  GOOGLE = "google",
  OTP = "otp",
}

interface otp {
  token: string;
  expiresAt: Date;
}

/** Where a signup's role names come from. */
enum RolesSource {
  /**
   * Ask nobody; returning [] lets performSignUp apply the configured `defaultRole`.
   *
   * No intent maps here today - it is kept for paths that deliberately bypass the
   * provider. OAuth is the live example: its DTO can never carry a discriminator, so
   * it takes `defaultRole` outright (currently inline in UserService).
   */
  Default,
  /**
   * `provider.roles(dto)` - and nothing else. Yields [] when no provider is registered
   * or when the provider declines to name any, which falls through to `defaultRole`.
   */
  Provider,
  /** The caller's own `dto.roles`. */
  Caller,
}

/**
 * The single place that decides, per intent, which entity a signup builds and where
 * its roles come from.
 *
 * Where an extension user provider is registered it is the authority on that app's user
 * roles, so every provider-backed intent asks it. `defaultRole` is the *fallback* for
 * when it names none - or when there is no provider at all - not the rule.
 *
 * SelfRegistration and ExtensionModel resolve identically today. They stay separate
 * intents because only SelfRegistration is gated on `allowPublicRegistration`, and
 * because "an anonymous visitor signing themselves up" and "an admin creating a user
 * from the model's own form" are different things that may yet need to diverge.
 *
 * `useProvider` is computable from `rolesSource` today (`Caller` implies false), but the
 * two answer different questions - "which entity?" and "which roles?" - that merely
 * coincide across these intents. Keep both, and change behaviour here, not at a call site.
 */
const SIGNUP_POLICY: Record<
  SignupIntent,
  { useProvider: boolean; rolesSource: RolesSource }
> = {
  [SignupIntent.SelfRegistration]: {
    useProvider: true,
    rolesSource: RolesSource.Provider,
  },
  [SignupIntent.ExtensionModel]: {
    useProvider: true,
    rolesSource: RolesSource.Provider,
  },
  [SignupIntent.CoreUser]: {
    useProvider: false,
    rolesSource: RolesSource.Caller,
  },
};

/** Deadline for a single login extension provider, unless it overrides it. */
const DEFAULT_LOGIN_EXTENSION_TIMEOUT_MS = 5000;

/** A registered login extension provider denied this attempt. */
export class LoginExtensionDeniedException extends UnauthorizedException {}

/**
 * A login extension provider malfunctioned or timed out while its failure
 * policy was fail-closed. 503, not 401: the credential was fine, the
 * dependency was not, and the client should retry.
 */
export class LoginExtensionUnavailableException extends ServiceUnavailableException {}

@Injectable()
export class AuthenticationService {
  private readonly logger = new Logger(AuthenticationService.name);
  // private readonly mailService: IMail;
  constructor(
    private readonly userService: UserService,
    // @InjectRepository(User) private readonly userRepository: Repository<User>,
    private readonly userRepository: UserRepository,
    private readonly hashingService: HashingService,
    private readonly jwtService: JwtService,
    private readonly activeSessionStorage: ActiveSessionStorageService,
    private readonly accessTokenDenylist: AccessTokenDenylistService,
    private readonly refreshTokenIdsStorage: RefreshTokenIdsStorageService,
    private readonly httpService: HttpService,
    // private readonly mailService: SMTPEMailService,
    private readonly mailServiceFactory: MailFactory,
    // private readonly smsService: Msg91OTPService,
    private readonly smsFactory: SmsFactory,
    private readonly whatsAppFactory: WhatsAppFactory,
    private readonly eventEmitter: EventEmitter2,
    private readonly settingService: SettingService,
    private readonly roleMetadataService: RoleMetadataService,
    private readonly userActivityHistoryService: UserActivityHistoryService,
    private readonly ssoCodeStorage: SsoCodeStorageService,
    private readonly metadataValidationService: MetadataValidationService,
    private readonly solidRegistry: SolidRegistry,

    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {
    // this.mailService = this.mailServiceFactory.getMailService();
  }

  private async getCompanyLogo(): Promise<string> {
    return this.settingService.getConfigValue<SolidCoreSetting>("companylogo");
  }

  async resolveUser(username: string, email: string) {
    return await this.userRepository.findOne({
      where: [{ username: username }, { email: email }],
      relations: {
        roles: true,
      },
    });
  }

  private async resolveUserForPasswordSignIn(username: string, email: string) {
    const normalizedEmail = email?.trim().toLowerCase();
    const query = (await this.userRepository
      .createSecurityRuleAwareQueryBuilder("u"))
      .leftJoinAndSelect("u.roles", "roles");

    if (username) {
      query.where("u.username = :username", { username });
    }
    if (normalizedEmail) {
      if (username) {
        query.orWhere("LOWER(u.email) = :email", { email: normalizedEmail });
      } else {
        query.where("LOWER(u.email) = :email", { email: normalizedEmail });
      }
    }

    return await query.getOne();
  }

  async updatePasswordDetails(user: User, newPassword: string) {
    user.password = await this.hashingService.hash(newPassword);
    user.passwordScheme = this.hashingService.name();
    user.passwordSchemeVersion = this.hashingService.currentVersion();
    user.rehashedAt = new Date();
    await this.userRepository.update(user.id, {
      password: user.password,
      passwordScheme: user.passwordScheme,
      passwordSchemeVersion: user.passwordSchemeVersion,
      rehashedAt: user.rehashedAt,
    });
    return user;
  }

  async resolveUserByVerificationToken(token: string) {
    return await this.userRepository.findOne({
      where: { verificationTokenOnForgotPassword: token },
      relations: { roles: true },
    });
  }

  /**
   * Runs the registered login extension chain for a user whose primary
   * credential has already been proven.
   *
   * Every call site invokes this after that path's credential check has
   * passed and before any token is minted, so the chain can only convert a
   * successful login into a failure - never the other way round.
   */
  async runLoginExtensions(
    user: User,
    ctxt: Omit<ILoginExtensionContext, "attemptId" | "startedAt">,
  ): Promise<void> {
    const wrappers = this.solidRegistry.getLoginExtensionProviders();

    // Guardrail: with no provider registered this is the entire cost of the
    // feature - one array read. No log line, nothing observable in any login
    // path. Do not "simplify" this early return away: it is what makes
    // absence structurally different from a provider that errors.
    if (wrappers.length === 0) return;

    const context: ILoginExtensionContext = {
      attemptId: randomUUID(),
      startedAt: new Date(),
      ...ctxt,
    };

    const providers = wrappers
      .map((w) => w.instance as ILoginExtensionProvider)
      .filter(Boolean)
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

    for (const provider of providers) {
      const providerName =
        provider.name?.() ?? provider.constructor?.name ?? "unknown";
      try {
        const result = await this.withLoginExtensionTimeout(
          provider.verifyLogin(user, context),
          provider.timeoutMs ?? DEFAULT_LOGIN_EXTENSION_TIMEOUT_MS,
          providerName,
        );

        if (result?.allow === false) {
          this.logger.warn(
            `Login denied by ${providerName} for user ${user.id} ` +
              `[attempt=${context.attemptId} channel=${context.channel}]: ` +
              `${result.reason ?? "no reason given"}`,
          );
          throw new LoginExtensionDeniedException(
            result.message ?? ERROR_MESSAGES.LOGIN_DENIED_BY_EXTENSION,
          );
        }
      } catch (e: any) {
        // Our own denial is a decision, not a malfunction, and is never
        // fail-opened.
        if (e instanceof LoginExtensionDeniedException) throw e;

        const policy = provider.failurePolicy ?? "fail-closed";
        this.logger.error(
          `Login extension ${providerName} failed ` +
            `[attempt=${context.attemptId} policy=${policy}]: ${e?.message}`,
          e?.stack,
        );
        if (policy === "fail-open") continue;
        throw new LoginExtensionUnavailableException(
          ERROR_MESSAGES.LOGIN_EXTENSION_UNAVAILABLE,
        );
      }
    }
  }

  /**
   * A provider that ignores its own timeouts must not be able to hang login,
   * so the deadline is enforced here rather than trusted to the provider.
   */
  private withLoginExtensionTimeout<T>(
    work: Promise<T>,
    ms: number,
    providerName: string,
  ): Promise<T> {
    if (!(ms > 0)) return work;
    let timer: NodeJS.Timeout;
    return Promise.race([
      work.finally(() => clearTimeout(timer)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `Login extension ${providerName} timed out after ${ms}ms`,
              ),
            ),
          ms,
        );
      }),
    ]);
  }

  private async validateUserForPasswordLogin(
    user: User,
    password: string,
  ): Promise<void> {
    if (!user.active) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_NOT_ACTIVE);
    }
    this.checkAccountBlocked(user);
    const isEqual = await this.hashingService.compare(
      password,
      user.password,
      user.passwordSchemeVersion,
    );
    if (!isEqual) {
      await this.incrementFailedAttempts(user);
      throw new UnauthorizedException(ERROR_MESSAGES.INVALID_CREDENTIALS);
    }
  }

  private async rehashPasswordIfRequired(
    user: User,
    password: string,
  ): Promise<void> {
    if (
      this.hashingService.needsRehash(user.password, user.passwordSchemeVersion)
    ) {
      await this.updatePasswordDetails(user, password);
    }
  }

  async signUp(
    signUpDto: SignUpDto & Record<string, any>,
    activeUser: ActiveUserData = null,
    intent: SignupIntent = SignupIntent.SelfRegistration,
  ): Promise<User> {
    const { useProvider, rolesSource } = SIGNUP_POLICY[intent];

    if (intent === SignupIntent.SelfRegistration) {
      this.assertPublicRegistrationEnabled();
    }

    const { entity, repo } = await this.userService.buildSignupTarget(
      signUpDto,
      useProvider,
    );
    const roles = this.resolveSignupRoles(signUpDto, rolesSource);

    return this.performSignUp({ ...signUpDto, roles }, entity, repo);
  }

  private resolveSignupRoles(
    dto: Record<string, any>,
    source: RolesSource,
  ): string[] {
    // Only `Caller` reads dto.roles. Anywhere else, roles in the body are ignored -
    // which is what keeps an anonymous caller from naming their own on a @Public()
    // endpoint - so say so rather than dropping them silently.
    if (source !== RolesSource.Caller && dto.roles?.length) {
      this.logger.warn(
        `Ignoring caller-supplied roles for "${dto.username}": roles on this path come from ` +
          (source === RolesSource.Provider
            ? "the extension user provider"
            : "the configured defaultRole"),
      );
    }

    switch (source) {
      case RolesSource.Provider:
        // Sole authority. Reading dto.roles as a preference or fallback would skip
        // roles(), which is where a provider validates its discriminator, and
        // CreateUserDto types roles as UpdateRoleMetadataDto[] where performSignUp
        // expects role-name strings. [] here falls through to `defaultRole`.
        //
        // Delegated to UserService.resolveProviderRoles - the one place that calls
        // provider.roles() - rather than looking up the registry here too, which is
        // what UserService.resolveSelfRegistrationRoles (the OAuth callers' equivalent
        // of this switch) also needs and previously duplicated.
        return this.userService.resolveProviderRoles(dto);

      case RolesSource.Caller:
        return dto.roles ?? [];

      case RolesSource.Default:
        return [];
    }
  }

  private async performSignUp<T extends User>(
    signUpDto: SignUpDto,
    entity: T,
    repo: Repository<T>,
  ): Promise<T> {
    try {
      await this.assertUniqueSignupIdentifiers(signUpDto);
      await this.metadataValidationService.validateCreateDto("user", signUpDto);

      const onForcePasswordChange =
        this.settingService.getConfigValue<SolidCoreSetting>(
          "forceChangePasswordOnFirstLogin",
        );
      const activateUserOnRegistration =
        this.settingService.getConfigValue<SolidCoreSetting>(
          "activateUserOnRegistration",
        );
      const defaultRole =
        this.settingService.getConfigValue<SolidCoreSetting>("defaultRole");

      var { user, pwd, autoGeneratedPwd } = await this.populateForSignup<T>(
        entity,
        signUpDto,
        activateUserOnRegistration,
        onForcePasswordChange,
      );
      // An explicitly supplied value wins over whatever the entity carries. The
      // entity's own flag cannot be trusted as a signal: User initialises it to
      // false, so "the provider set it" is indistinguishable from "nobody set it".
      const privateDto = signUpDto as { isAllowedToGenerateApiKeys?: boolean };
      if (privateDto.isAllowedToGenerateApiKeys !== undefined) {
        user.isAllowedToGenerateApiKeys = privateDto.isAllowedToGenerateApiKeys;
      }
      const savedUser = await repo.save(user);
      const userRoles = signUpDto.roles ?? [];
      if (
        (signUpDto.roles?.length ?? 0) === 0 &&
        signUpDto.username !== "sa" &&
        defaultRole
      ) {
        userRoles.push(defaultRole);
      }
      await this.handlePostSignup(savedUser, userRoles, pwd, autoGeneratedPwd);
      await this.handlePasswordlessSignupOtp(savedUser, signUpDto, autoGeneratedPwd, repo);
      this.triggerRegistrationEvent(savedUser);

      return savedUser;
    } catch (err: any) {
      const pgUniqueViolationErrorCode = "23505";
      if (err.code === pgUniqueViolationErrorCode) {
        throw new ConflictException(
          parseUniqueConstraintError(
            err.detail || ERROR_MESSAGES.UNIQUE_CONSTRAINT_VIOLATION,
          ),
        );
      }
      throw err;
    }
  }

  /**
   * Always queries the base `User` repository, never the caller's repository.
   *
   * `User` is a `@TableInheritance` root, so a child repository scopes every query
   * to its own discriminator. Checking through one would only compare against users
   * of the same subtype, and `email`/`mobile` carry non-unique `@Index()` - there is
   * no database constraint behind them to catch what the query misses. A duplicate
   * against a base `User` or a sibling subtype would be silently accepted.
   */
  private async assertUniqueSignupIdentifiers(
    signUpDto: SignUpDto,
  ): Promise<void> {
    const username = signUpDto.username?.trim();
    const email = signUpDto.email?.trim();
    const mobile = signUpDto.mobile?.trim();

    const where: FindOptionsWhere<User>[] = [];

    if (username) {
      where.push({ username });
    }

    if (email) {
      where.push({ email });
    }

    if (mobile) {
      where.push({ mobile });
    }

    if (where.length === 0) {
      return;
    }

    const existingUser = await this.userRepository.findOne({ where });

    if (!existingUser) {
      return;
    }

    if (email && existingUser.email === email) {
      throw new ConflictException(
        `A user with email address "${email}" already exists.`,
      );
    }

    if (mobile && existingUser.mobile === mobile) {
      throw new ConflictException(
        `A user with mobile number "${mobile}" already exists.`,
      );
    }

    if (username && existingUser.username === username) {
      throw new ConflictException(
        `A user with username "${username}" already exists.`,
      );
    }

    throw new ConflictException(ERROR_MESSAGES.USER_ALREADY_EXISTS);
  }

  private async handlePasswordlessSignupOtp<T extends User>(
    user: T,
    signUpDto: SignUpDto,
    autoGeneratedPwd: string,
    repo: Repository<T>,
  ): Promise<void> {
    const isPasswordProvided = !!signUpDto.password;
    const isAutoGeneratedPassword = !!autoGeneratedPwd;
    if (isPasswordProvided || isAutoGeneratedPassword) {
      return;
    }

    if (!user.mobile) {
      this.logger.warn(
        `Skipping passwordless signup OTP WhatsApp notification for user ${user.username}: mobile is missing.`,
      );
      return;
    }

    const isPasswordlessRegistrationEnabled =
      await this.isPasswordlessRegistrationEnabled();
    if (!isPasswordlessRegistrationEnabled) {
      return;
    }

    await this.assignRegistrationOtp(
      PasswordlessRegistrationValidateWhatSources.MOBILE,
      user,
    );
    await repo.save(user);
    await this.notifyUserOnOtpInitiateRegistration(
      user,
      PasswordlessRegistrationValidateWhatSources.MOBILE,
    );
  }

  /** @deprecated Use IExtensionUserCreationProvider instead. Kept for backward compatibility. */
  async signupForExtensionUser<T extends User>(
    signUpDto: SignUpDto,
    extensionUserDto: DeepPartial<T>,
    extensionUserRepo: Repository<T>,
  ): Promise<T> {
    const entity = extensionUserRepo.create(extensionUserDto);
    return this.performSignUp(signUpDto, entity, extensionUserRepo);
  }

  private async populateForSignup<T extends User>(
    user: T,
    signUpDto: SignUpDto,
    isUserActive: boolean = true,
    onForcePasswordChange?: boolean,
  ) {
    // const user = new User();
    let autoGeneratedPwdPermission =
      this.settingService.getConfigValue<SolidCoreSetting>(
        "iamAutoGeneratedPassword",
      );
    if (signUpDto.roles && signUpDto.roles.length > 0) {
      for (let i = 0; i < signUpDto.roles.length; i++) {
        const roleName = signUpDto.roles[i];
        await this.roleMetadataService.assertRoleExistsByName(roleName);
      }
    }
    user.username = signUpDto.username;
    user.email = signUpDto.email;
    // `fullName` is optional on SignUpDto and the stock signup screen only sends it when
    // showNameFieldsForRegistration is on, so assigning it unconditionally left every
    // self-registered user with a null display name. `username` is always present -
    // non-nullable on the entity and @IsNotEmpty() on the DTO - so it is a safe fallback.
    // `||` rather than `??`: a form posting an empty string means "not supplied" too.
    user.fullName = signUpDto.fullName?.trim() || signUpDto.username;
    user.forcePasswordChange = onForcePasswordChange;
    if (signUpDto.mobile) {
      user.mobile = signUpDto.mobile;
    }
    // this.logger.debug("user", user);

    // If password has been specified by the user, then we simply create & activate the user based on the configuration parameter "activateUserOnRegistration".
    let pwd = "";
    let autoGeneratedPwd = "";

    // User has specified password
    if (signUpDto.password) {
      pwd = await this.hashingService.hash(signUpDto.password);
    }
    // User has not specified password
    else {
      // When user does not specify password, and system is configured to auto generate passwords.
      if (autoGeneratedPwdPermission?.toString().toLowerCase() === "true") {
        autoGeneratedPwd = this.generatePassword();
        pwd = await this.hashingService.hash(autoGeneratedPwd);
        user.forcePasswordChange = true;
      }
      // When user does not specify password, and system is not configured to auto generate passwords.
      else {
        // This means that most likely the system is going to be using password-less login.
        // If that is not the case then we can raise a bad request exception...
        if (!(await this.isPasswordlessRegistrationEnabled())) {
          this.logger.error(
            "User being created without password, and password less login is also not enabled in the system. Is this intentional?",
          );
          throw new BadRequestException(
            ERROR_MESSAGES.PASSWORDLESS_REGISTRATION_DISABLED,
          );
        }

        // Save the hash of the blank password, anyways since passwordless login is enabled it does not matter.
        pwd = await this.hashingService.hash(pwd);
      }
    }

    user.password = pwd;
    user.passwordScheme = this.hashingService.name(); // e.g. bcrypt
    user.passwordSchemeVersion = this.hashingService.currentVersion(); // e.g. 1, 2, 3 ...
    user.active = isUserActive;
    return { user, pwd, autoGeneratedPwd };
  }

  private async handlePostSignup(
    user: User,
    roles: string[] = [],
    pwd: string,
    autoGeneratedPwd: string,
  ) {
    await this.userService.initializeRolesForNewUser(roles, user);

    // if forcePasswordChange is true, then we trigger an email to the user to change the password, this needs to be done using a queue.
    // Create a new method like notifyUserOnForcePasswordChange, create a new email template we can call it on-force-password-change this template to include the random password
    if (user.forcePasswordChange && autoGeneratedPwd) {
      try {
        await this.notifyUserOnForcePasswordChange(user, autoGeneratedPwd);
      } catch (error: any) {
        this.logger.error(
          `Failed to send force-password-change email for user ${user.id}: ${error?.message ?? error}`,
        );
      }
    }

    // Send welcome notifications (email/SMS) if enabled.
    try {
      await this.notifyUserOnSignup(user);
    } catch (error: any) {
      this.logger.error(
        `Failed to send signup notifications for user ${user.id}: ${error?.message ?? error}`,
      );
    }
  }

  generatePassword(length: number = 8): string {
    const upperCase = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const lowerCase = "abcdefghijklmnopqrstuvwxyz";
    const numbers = "0123456789";
    const specialChars = "@$#";
    const allChars = upperCase + lowerCase + numbers + specialChars;

    let password = "";

    for (let i = 0; i < length; i++) {
      const randomIndex = Math.floor(Math.random() * allChars.length);
      password += allChars[randomIndex];
    }

    return password;
  }

  private async notifyUserOnForcePasswordChange(
    user: User,
    autoGeneratedPwd: string,
  ) {
    const companyLogo = await this.getCompanyLogo();
    const mailService = this.mailServiceFactory.getMailService();
    mailService.sendEmailUsingTemplate(
      user.email,
      "on-force-password-change",
      {
        solidAppName:
          this.settingService.getConfigValue<SolidCoreSetting>("appTitle"),
        solidAppWebsiteUrl:
          this.settingService.getConfigValue<SolidCoreSetting>(
            "solidAppWebsiteUrl",
          ),
        frontendLoginPageUrl:
          this.settingService.getConfigValue<SolidCoreSetting>(
            "frontendLoginPageUrl",
          ),
        email: user.email,
        fullName: user.fullName,
        userName: user.username,
        password: autoGeneratedPwd,
        companyLogoUrl: companyLogo,
      },
      this.settingService.getConfigValue<SolidCoreSetting>("shouldQueueEmails"),
      null,
      null,
      "user",
      user.id,
    );
  }

  private async isWelcomeEmailEnabled(): Promise<boolean> {
    const sendWelcomeEmailOnSignup =
      this.settingService.getConfigValue<SolidCoreSetting>(
        "sendWelcomeEmailOnSignup",
      );
    return sendWelcomeEmailOnSignup;
  }

  private async isWelcomeSmsEnabled(): Promise<boolean> {
    const sendWelcomeSmsOnSignup =
      this.settingService.getConfigValue<SolidCoreSetting>(
        "sendWelcomeSmsOnSignup",
      );
    return sendWelcomeSmsOnSignup;
  }

  private async notifyUserOnSignup(user: User) {
    const companyLogo = await this.getCompanyLogo();
    // Email welcome
    if (await this.isWelcomeEmailEnabled()) {
      const mailService = this.mailServiceFactory.getMailService();
      mailService.sendEmailUsingTemplate(
        user.email,
        "email-on-signup",
        {
          solidAppName:
            this.settingService.getConfigValue<SolidCoreSetting>("appTitle"),
          solidAppWebsiteUrl:
            this.settingService.getConfigValue<SolidCoreSetting>(
              "solidAppWebsiteUrl",
            ),
          frontendLoginPageUrl:
            this.settingService.getConfigValue<SolidCoreSetting>(
              "frontendLoginPageUrl",
            ),
          email: user.email,
          fullName: user.fullName,
          userName: user.username,
          companyLogoUrl: companyLogo,
        },
        this.settingService.getConfigValue<SolidCoreSetting>(
          "shouldQueueEmails",
        ),
        null,
        null,
        "user",
        user.id,
      );
    }

    // SMS welcome
    const isWelcomeSmsEnabled = await this.isWelcomeSmsEnabled();
    if (isWelcomeSmsEnabled && user.mobile) {
      const smsService = this.smsFactory.getSmsService();
      smsService.sendSMSUsingTemplate(
        user.mobile,
        "text-on-signup",
        {
          solidAppName:
            this.settingService.getConfigValue<SolidCoreSetting>("appTitle"),
          frontendLoginPageUrl:
            this.settingService.getConfigValue<SolidCoreSetting>(
              "frontendLoginPageUrl",
            ),
          firstName: user.username,
          fullName: user.fullName ? user.fullName : user.username,
        },
        this.settingService.getConfigValue<SolidCoreSetting>("shouldQueueSms"),
      );
    }
  }

  /**
   * Gates *self-service* account creation only - the public register endpoints, where
   * an anonymous visitor creates their own account. Callers that create a user on
   * someone else's behalf (the admin console, an extension model's CRUD form, the
   * seeders) are deliberately unaffected, so turning this off does not disable user
   * creation across the system.
   *
   * Compared against both representations because `getConfigValue` returns the raw
   * cached value, which is a boolean when it comes from the provider default and a
   * string once persisted or edited through the Settings screen - see the same
   * defensive comparison for `mcpEnabled` in setting.service.ts. A plain falsy check
   * would read `'false'` as truthy and never fire.
   */
  private assertPublicRegistrationEnabled(): void {
    const allowPublicRegistration =
      this.settingService.getConfigValue<SolidCoreSetting>(
        "allowPublicRegistration",
      );
    if (allowPublicRegistration === false || allowPublicRegistration === "false") {
      throw new ForbiddenException(ERROR_MESSAGES.PUBLIC_REGISTRATION_DISABLED);
    }
  }

  async otpInitiateRegistration(signUpDto: OTPSignUpDto) {
    this.assertPublicRegistrationEnabled();

    const isPasswordlessRegistrationEnabled =
      await this.isPasswordlessRegistrationEnabled();
    if (!isPasswordlessRegistrationEnabled) {
      throw new BadRequestException(
        ERROR_MESSAGES.PASSWORDLESS_REGISTRATION_DISABLED,
      );
    }

    const validationSource = this.resolvePasswordlessValidationSource();
    this.validateOtpRegistrationInput(signUpDto, validationSource);

    const existingUser = await this.findExistingRegistrationUser(signUpDto);
    if (isNotEmpty(existingUser) && existingUser.active) {
      throw new ConflictException(ERROR_MESSAGES.USER_ALREADY_EXISTS);
    }

    try {
      const user = await this.resolveUserForOtpRegistration(
        existingUser,
        signUpDto,
        validationSource,
      );
      await this.notifyUserOnOtpInitiateRegistration(user, validationSource);
    } catch (err: any) {
      if (err.code === "23505") {
        throw new ConflictException(ERROR_MESSAGES.USER_ALREADY_EXISTS);
      }
      throw err;
    }

    return { message: SUCCESS_MESSAGES.OTP_SENT_SUCCESS_REGISTRATION };
  }

  private validateOtpRegistrationInput(
    signUpDto: OTPSignUpDto,
    validationSource: string,
  ): void {
    if (
      validationSource === PasswordlessRegistrationValidateWhatSources.EMAIL &&
      isEmpty(signUpDto.email)
    ) {
      throw new BadRequestException(
        ERROR_MESSAGES.EMAIL_REQUIRED_FOR_VALIDATION,
      );
    }
    if (
      validationSource === PasswordlessRegistrationValidateWhatSources.MOBILE &&
      isEmpty(signUpDto.mobile)
    ) {
      throw new BadRequestException(
        ERROR_MESSAGES.MOBILE_REQUIRED_FOR_VALIDATION,
      );
    }
  }

  private async findExistingRegistrationUser(
    signUpDto: OTPSignUpDto,
  ): Promise<User> {
    return this.userRepository.findOne({
      //TODO Perhaps we should use the user service instead of the repository directly.
      where: [
        { email: signUpDto.email },
        { mobile: signUpDto.mobile },
        { username: signUpDto.username },
      ],
    });
  }

  private resolvePasswordlessValidationSource(): string {
    return this.settingService.getConfigValue<SolidCoreSetting>(
      "passwordlessRegistrationValidateWhat",
    );
  }

  private async resolveUserForOtpRegistration(
    existingUser: User,
    signUpDto: OTPSignUpDto,
    validationSource: string,
  ): Promise<User> {
    if (isEmpty(existingUser)) {
      // Resolved before anything is written: where a provider requires its discriminator
      // roles() throws, and that should surface as a rejected request rather than as a
      // half-registered user with no roles.
      const roles = this.resolveSignupRoles(
        signUpDto,
        SIGNUP_POLICY[SignupIntent.SelfRegistration].rolesSource,
      );

      // A new registration is saved through whichever repository createUser resolved,
      // which is the provider's when the app registers one.
      const { entity: user, repo } = await this.createUser(signUpDto);
      user.active = false; // User will be activated only after OTP verification, hence setting active to false for new user.
      await this.assignRegistrationOtp(validationSource, user);
      await repo.save(user);

      // The provider named none, or there is no provider: fall back to the configured
      // default, matching what performSignUp does on the password paths. Built as a
      // fresh array rather than mutating `roles` - RolesSource.Provider can return
      // whatever reference the provider's roles() handed back.
      const defaultRole = this.settingService.getConfigValue<SolidCoreSetting>("defaultRole");
      const effectiveRoles = roles.length ? roles : [defaultRole].filter(Boolean);

      // initializeRolesForNewUser always grants "Internal User" - the baseline every
      // other signup path gets via handlePostSignup - which this branch previously
      // skipped entirely by calling addRolesToUser/addRoleToUser directly. Without it
      // an OTP-registered user could not even read their own User record: the
      // "Internal User" role is what carries that security rule.
      await this.userService.initializeRolesForNewUser(effectiveRoles, user);
      return user;
    }

    // An existing row is saved back through the base repository: `User` is the
    // inheritance root, so TypeORM hydrated it as its own subclass on the way in and
    // round-trips the discriminator on the way out.
    const user = existingUser;
    await this.assignRegistrationOtp(validationSource, user);
    await this.userRepository.save(user);
    return user;
  }

  /**
   * Creates a new user entity for OTP registration - of whichever type this app
   * registers its users as, since passwordless signup is self-registration like any
   * other. Returns the repository alongside it, because a provider-built entity has
   * to be saved through the provider's own repository.
   */
  private async createUser(
    signUpDto: OTPSignUpDto,
  ): Promise<{ entity: User; repo: Repository<User> }> {
    const { useProvider } = SIGNUP_POLICY[SignupIntent.SelfRegistration];
    const { entity, repo } = await this.userService.buildSignupTarget(
      signUpDto,
      useProvider,
    );

    entity.username = signUpDto.username;
    entity.email = signUpDto.email;
    entity.mobile = signUpDto.mobile;
    // OTPSignUpDto declares no `fullName`, so username is the only source here. Mirrors the fallback in populateForSignup, which this path does not go through.
    entity.fullName = signUpDto.fullName?.trim() || signUpDto.username;
    entity.customPayload = signUpDto.customPayload;
    entity.lastLoginProvider = LoginProvider.OTP;

    return { entity, repo };
  }

  // Generate the validation tokens for the user i.e (system configured + user provided)
  private async assignRegistrationOtp(
    passwordlessRegistrationValidateWhat: string,
    user: User,
  ) {
    if (!passwordlessRegistrationValidateWhat) {
      throw new BadRequestException(ERROR_MESSAGES.VALIDATION_SOURCE_REQUIRED);
    }
    const autoLoginUserOnRegistration =
      this.settingService.getConfigValue<SolidCoreSetting>(
        "autoLoginUserOnRegistration",
      );
    if (
      passwordlessRegistrationValidateWhat ===
      PasswordlessRegistrationValidateWhatSources.EMAIL
    ) {
      const { token, expiresAt } = await this.otp();
      user.emailVerificationTokenOnRegistration = token;
      user.emailVerificationTokenOnRegistrationExpiresAt = expiresAt;
      if (autoLoginUserOnRegistration) {
        user.emailVerificationTokenOnLogin = token;
        user.emailVerificationTokenOnLoginExpiresAt = expiresAt;
      }
    }
    if (
      passwordlessRegistrationValidateWhat ===
      PasswordlessRegistrationValidateWhatSources.MOBILE
    ) {
      const { token, expiresAt } = await this.otp();
      user.mobileVerificationTokenOnRegistration = token;
      user.mobileVerificationTokenOnRegistrationExpiresAt = expiresAt;
      if (autoLoginUserOnRegistration) {
        user.mobileVerificationTokenOnLogin = token;
        user.mobileVerificationTokenOnLoginExpiresAt = expiresAt;
      }
    }
  }

  private async notifyUserOnOtpInitiateRegistration(
    user: User,
    registrationValidationSource: string,
  ) {
    const companyLogo = await this.getCompanyLogo();
    if (
      registrationValidationSource ===
      PasswordlessRegistrationValidateWhatSources.EMAIL
    ) {
      const mailService = this.mailServiceFactory.getMailService();
      mailService.sendEmailUsingTemplate(
        user.email,
        "otp-on-register",
        {
          solidAppName:
            this.settingService.getConfigValue<SolidCoreSetting>("appTitle"),
          solidAppWebsiteUrl:
            this.settingService.getConfigValue<SolidCoreSetting>(
              "solidAppWebsiteUrl",
            ),
          firstName: user.username,
          fullName: user.fullName ? user.fullName : user.username,
          emailVerificationTokenOnRegistration:
            user.emailVerificationTokenOnRegistration,
          companyLogoUrl: companyLogo,
        },
        this.settingService.getConfigValue<SolidCoreSetting>(
          "shouldQueueEmails",
        ),
        null,
        null,
        "user",
        user.id,
      );
    }
    if (
      registrationValidationSource ===
      PasswordlessRegistrationValidateWhatSources.MOBILE
    ) {
      const templateParams = {
        solidAppName:
          this.settingService.getConfigValue<SolidCoreSetting>("appTitle"),
        otp: user.mobileVerificationTokenOnRegistration,
        mobileVerificationTokenOnRegistration:
          user.mobileVerificationTokenOnRegistration,
        firstName: user.username,
        fullName: user.fullName ? user.fullName : user.username,
        companyLogoUrl: companyLogo,
      };

      const whatsappDestination = this.normalizeWhatsAppDestination(
        user.mobile,
      );
      const gupshupTemplateAppName =
        process.env.COMMON_GUPSHUP_APP_NAME || "Gupshup";
      const whatsappTemplateId =
        this.settingService.getConfigValue<SolidCoreSetting>(
          "otpWhatsappTemplateId",
        ) || "common_otp";
      const whatsappIndependentEnabled =
        this.settingService.getConfigValue<SolidCoreSetting>(
          "otpWhatsappIndependentEnabled",
        ) !== false;

      let smsSent = false;
      let whatsappSent = false;
      let smsErrorMessage: string | undefined;
      let whatsappErrorMessage: string | undefined;

      this.logger.debug(
        `OTP SMS send attempt: destination=${user.mobile}, whatsappDestination=${whatsappDestination}`,
      );

      try {
        const smsService = this.smsFactory.getSmsService();
        await smsService.sendSMSUsingTemplate(
          user.mobile,
          "otp-on-register",
          templateParams,
          false,
        );
        smsSent = true;
      } catch (smsError: any) {
        smsErrorMessage = smsError?.message;
        this.logger.warn(
          `OTP SMS failed: destination=${user.mobile}, message=${smsErrorMessage}`,
        );
      }

      if (whatsappIndependentEnabled) {
        if (!whatsappDestination) {
          whatsappErrorMessage = "Normalized WhatsApp destination is empty";
          this.logger.error(
            `Independent OTP WhatsApp skipped: destination=${user.mobile}, message=${whatsappErrorMessage}`,
          );
        } else {
          this.logger.debug(
            `Independent OTP WhatsApp send attempt: destination=${user.mobile}, whatsappDestination=${whatsappDestination}, templateId=${whatsappTemplateId}`,
          );
          try {
            await this.sendOtpToWhatsappProvider(
              whatsappDestination,
              String(whatsappTemplateId),
              String(gupshupTemplateAppName),
              String(templateParams.otp || ""),
            );
            whatsappSent = true;
            this.logger.log(
              `Independent OTP WhatsApp success: destination=${user.mobile}, whatsappDestination=${whatsappDestination}, templateId=${whatsappTemplateId}`,
            );
          } catch (waError: any) {
            whatsappErrorMessage = waError?.message;
            this.logger.error(
              `Independent OTP WhatsApp failed: destination=${user.mobile}, whatsappDestination=${whatsappDestination}, templateId=${whatsappTemplateId}, message=${whatsappErrorMessage}`,
            );
          }
        }
      }

      if (!smsSent && !whatsappSent) {
        throw new Error(
          `OTP delivery failed on both channels. smsError=${smsErrorMessage || "unknown"}, whatsappError=${whatsappErrorMessage || "disabled/unknown"}`,
        );
      }
    }
  }

  private normalizeWhatsAppDestination(rawMobile: string): string {
    const raw = (rawMobile || "").trim();
    let sanitized = raw.replace(/[^\d+]/g, "");

    if (sanitized.startsWith("00")) {
      sanitized = `+${sanitized.slice(2)}`;
    }

    const defaultDialCode = String(
      this.settingService.getConfigValue<SolidCoreSetting>(
        "otpDefaultCountryDialCode",
      ) || "",
    ).replace(/\D/g, "");

    if (sanitized.startsWith("+")) {
      const e164Digits = sanitized.slice(1).replace(/\D/g, "");
      if (e164Digits.length >= 8 && e164Digits.length <= 15) {
        return e164Digits;
      }
    }

    const digits = sanitized.replace(/\D/g, "");

    if (digits.length >= 11 && digits.length <= 15) {
      return digits;
    }

    if (digits.length === 10 && defaultDialCode) {
      return `${defaultDialCode}${digits}`;
    }

    return digits;
  }

  private async sendOtpToWhatsappProvider(
    destination: string,
    templateId: string,
    appName: string,
    otp: string,
  ): Promise<void> {
    const whatsappService = this.whatsAppFactory.getWhatsappService();
    await whatsappService.sendWhatsAppMessage(destination, null, {
      type: "text",
      text: `${appName} OTP is ${otp}. It is valid for 10 mins.`,
    });
  }

  async otpConfirmRegistration(confirmSignUpDto: OTPConfirmOTPDto) {
    const isPasswordlessRegistrationEnabled =
      await this.isPasswordlessRegistrationEnabled();
    if (!isPasswordlessRegistrationEnabled) {
      throw new BadRequestException(
        ERROR_MESSAGES.PASSWORDLESS_REGISTRATION_DISABLED,
      );
    }

    const { type, identifier, otp } = confirmSignUpDto;
    if (
      type !== PasswordlessRegistrationValidateWhatSources.EMAIL &&
      type !== PasswordlessRegistrationValidateWhatSources.MOBILE
    ) {
      throw new BadRequestException(ERROR_MESSAGES.INVALID_VERIFICATION_TYPE);
    }

    const user = await this.findUserByRegistrationIdentifier(type, identifier);
    this.validateRegistrationOtp(user, otp, type);
    this.clearRegistrationOtp(user, type);
    user.active =
      this.settingService.getConfigValue<SolidCoreSetting>(
        "activateUserOnRegistration",
      ) &&
      (await this.areAllPasswordlessRegistrationValidationSourcesVerified(
        user,
      ));

    const savedUser: User = await this.userRepository.save(user);
    this.triggerRegistrationEvent(savedUser);
    return {
      active: savedUser.active,
      message: `User registration verified for ${type}`,
    };
  }

  private async findUserByRegistrationIdentifier(
    type: PasswordlessRegistrationValidateWhatSources,
    identifier: string,
  ): Promise<User> {
    const where =
      type === PasswordlessRegistrationValidateWhatSources.EMAIL
        ? { email: identifier }
        : { mobile: identifier };
    const user = await this.userRepository.findOne({ where });
    if (!user) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_NOT_FOUND);
    }
    return user;
  }

  private validateRegistrationOtp(
    user: User,
    otp: string,
    type: PasswordlessRegistrationValidateWhatSources,
  ): void {
    const isEmail = type === PasswordlessRegistrationValidateWhatSources.EMAIL;
    const token = isEmail
      ? user.emailVerificationTokenOnRegistration
      : user.mobileVerificationTokenOnRegistration;
    const expiresAt = isEmail
      ? user.emailVerificationTokenOnRegistrationExpiresAt
      : user.mobileVerificationTokenOnRegistrationExpiresAt;

    if (token !== otp) {
      throw new UnauthorizedException(ERROR_MESSAGES.INVALID_OTP);
    }
    if (expiresAt < new Date()) {
      throw new UnauthorizedException(ERROR_MESSAGES.OTP_EXPIRED);
    }
  }

  private clearRegistrationOtp(
    user: User,
    type: PasswordlessRegistrationValidateWhatSources,
  ): void {
    if (type === PasswordlessRegistrationValidateWhatSources.EMAIL) {
      user.emailVerifiedOnRegistrationAt = new Date();
      user.emailVerificationTokenOnRegistration = null;
      user.emailVerificationTokenOnRegistrationExpiresAt = null;
    } else {
      user.mobileVerifiedOnRegistrationAt = new Date();
      user.mobileVerificationTokenOnRegistration = null;
      user.mobileVerificationTokenOnRegistrationExpiresAt = null;
    }
  }

  private triggerRegistrationEvent(savedUser: User) {
    // Trigger events for user registration.
    const event = new EventDetails<User>(EventType.USER_REGISTERED, savedUser);
    this.eventEmitter.emit(EventType.USER_REGISTERED, event);
  }

  private async areAllPasswordlessRegistrationValidationSourcesVerified(
    user: User,
  ): Promise<boolean> {
    const registrationValidationSource =
      this.resolvePasswordlessValidationSource();
    if (
      registrationValidationSource ===
      PasswordlessRegistrationValidateWhatSources.EMAIL
    ) {
      if (!user.emailVerifiedOnRegistrationAt) {
        return false;
      }
    }
    if (
      registrationValidationSource ===
      PasswordlessRegistrationValidateWhatSources.MOBILE
    ) {
      if (!user.mobileVerifiedOnRegistrationAt) {
        return false;
      }
    }
    return true;
  }

  private async otp(): Promise<otp> {
    const now = new Date();
    const otpExpiry =
      this.settingService.getConfigValue<SolidCoreSetting>("otpExpiry");
    now.setMinutes(now.getMinutes() + otpExpiry);
    return {
      token: randomInt(100000, 999999).toString(),
      expiresAt: now,
    };
  }

  private getDummyOtpForUser(user?: User): string | undefined {
    const dummyOtp =
      this.settingService.getConfigValue<SolidCoreSetting>("dummyOtp");
    if (!dummyOtp || !user?.username) {
      return undefined;
    }
    const allowedUsers = this.getDummyOtpUsers();
    if (!allowedUsers.size) {
      return undefined;
    }
    const username = user.username.trim().toLowerCase();
    if (!username) {
      return undefined;
    }
    return allowedUsers.has(username) ? dummyOtp : undefined;
  }

  private getDummyOtpUsers(): Set<string> {
    const rawUsers =
      this.settingService.getConfigValue<SolidCoreSetting>("dummyOtpUsers");
    if (!rawUsers || typeof rawUsers !== "string") {
      return new Set();
    }
    return new Set(
      rawUsers
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  async signIn(signInDto: SignInDto) {
    const user = await this.resolveUserForPasswordSignIn(
      signInDto.username,
      signInDto.email,
    );
    if (!user) {
      throw new UnauthorizedException(ERROR_MESSAGES.INVALID_CREDENTIALS);
    }
    await this.  validateUserForPasswordLogin(user, signInDto.password);
    await this.rehashPasswordIfRequired(user, signInDto.password);
    await this.resetFailedAttempts(user);

    await this.runLoginExtensions(user, {
      channel: LoginExtensionChannel.PASSWORD,
    });

    const tokens = await this.generateTokens(user);

    await this.userActivityHistoryService.logEvent("login", user);

    return {
      user: {
        email: user.email,
        mobile: user.mobile,
        username: user.username,
        forcePasswordChange: user.forcePasswordChange,
        id: user.id,
        roles: user.roles.map((role) => role.name),
      },
      ...tokens,
    };
  }

  private maskEmail(email: string): string {
    if (!email) return null;

    const [localPart, domain] = email.split("@");
    if (localPart.length <= 2) {
      return `${localPart[0]}***@${domain}`;
    }

    const visibleStart = localPart.slice(0, 2);
    const visibleEnd = localPart.slice(-1);
    return `${visibleStart}***${visibleEnd}@${domain}`;
  }

  private maskMobile(mobile: string): string {
    if (!mobile) return null;

    if (mobile.length <= 4) {
      return mobile;
    }

    const visibleEnd = mobile.slice(-4);
    return `***${visibleEnd}`;
  }

  async otpInitiateLogin(signInDto: OTPSignInDto) {
    const isPasswordlessRegistrationEnabled =
      await this.isPasswordlessRegistrationEnabled();
    if (!isPasswordlessRegistrationEnabled) {
      throw new BadRequestException(
        ERROR_MESSAGES.PASSWORDLESS_REGISTRATION_DISABLED,
      );
    }

    const type = this.resolveLoginType(signInDto);
    const user = await this.findUserForLogin(type, signInDto.identifier);
    const dummyOtp = this.getDummyOtpForUser(user);
    if (!dummyOtp) {
      await this.assignLoginOtp(user, type);
      await this.notifyUserOnOtpInititateLogin(user, type);
    }
    return this.buildLoginOtpResponse(user, type);
  }

  private resolveLoginType(
    signInDto: OTPSignInDto,
  ): PasswordlessLoginValidateWhatSources {
    const setting = this.settingService.getConfigValue<SolidCoreSetting>(
      "passwordlessLoginValidateWhat",
    ) as PasswordlessLoginValidateWhatSources;

    if (setting === PasswordlessLoginValidateWhatSources.SELECTABLE) {
      if (
        signInDto.type !== PasswordlessLoginValidateWhatSources.EMAIL &&
        signInDto.type !== PasswordlessLoginValidateWhatSources.MOBILE
      ) {
        throw new BadRequestException(ERROR_MESSAGES.INVALID_VERIFICATION_TYPE);
      }
      return signInDto.type as PasswordlessLoginValidateWhatSources;
    }

    if (
      setting === PasswordlessLoginValidateWhatSources.EMAIL ||
      setting === PasswordlessLoginValidateWhatSources.MOBILE
    ) {
      return setting;
    }

    throw new BadRequestException(ERROR_MESSAGES.INVALID_VERIFICATION_TYPE);
  }

  private async resolveUserForOtpEmailSignIn(identifier: string,options: { withRoles?: boolean } = {},): Promise<User | null> {
    const normalizedEmail = identifier?.trim().toLowerCase();
    const query =
      await this.userRepository.createSecurityRuleAwareQueryBuilder("u");

    if (options.withRoles) {
      query.leftJoinAndSelect("u.roles", "roles");
    }

    query.where("u.username = :username", { username: identifier });

    if (normalizedEmail) {
      query.orWhere("LOWER(u.email) = :email", { email: normalizedEmail });
    }

    return await query.getOne();
  }

  private async findUserForLogin(
    type: PasswordlessLoginValidateWhatSources,
    identifier: string,
    options: { withRoles?: boolean } = {},
  ): Promise<User> {
    const user =
      type === PasswordlessLoginValidateWhatSources.EMAIL
        ? await this.resolveUserForOtpEmailSignIn(identifier, options)
        : await this.userRepository.findOne({
            where: [{ username: identifier }, { mobile: identifier }],
            ...(options.withRoles ? { relations: { roles: true } } : {}),
          });
    if (!user) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_NOT_FOUND);
    }
    if (!user.active) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_INACTIVE);
    }
    return user;
  }

  private async assignLoginOtp(
    user: User,
    type: PasswordlessLoginValidateWhatSources,
  ): Promise<void> {
    const { token, expiresAt } = await this.otp();
    if (type === PasswordlessLoginValidateWhatSources.EMAIL) {
      user.emailVerificationTokenOnLogin = token;
      user.emailVerificationTokenOnLoginExpiresAt = expiresAt;
      await this.userRepository.update(user.id, {
        emailVerificationTokenOnLogin: token,
        emailVerificationTokenOnLoginExpiresAt: expiresAt,
      });
    } else {
      user.mobileVerificationTokenOnLogin = token;
      user.mobileVerificationTokenOnLoginExpiresAt = expiresAt;
      await this.userRepository.update(user.id, {
        mobileVerificationTokenOnLogin: token,
        mobileVerificationTokenOnLoginExpiresAt: expiresAt,
      });
    }
  }

  private buildLoginOtpResponse(
    user: User,
    type: PasswordlessLoginValidateWhatSources,
  ) {
    const maskedIdentifier =
      type === PasswordlessLoginValidateWhatSources.EMAIL
        ? { email: this.maskEmail(user.email) }
        : { mobile: this.maskMobile(user.mobile) };
    return {
      message: SUCCESS_MESSAGES.OTP_SENT_SUCCESS_LOGIN,
      user: maskedIdentifier,
    };
  }

  private async notifyUserOnOtpInititateLogin(
    user: User,
    loginType: PasswordlessLoginValidateWhatSources,
  ) {
    const companyLogo = await this.getCompanyLogo();
    const dummyOtp = this.getDummyOtpForUser(user);

    if (dummyOtp) return; // Do nothing if dummy otp is configured.
    if (loginType === PasswordlessLoginValidateWhatSources.EMAIL) {
      const mailService = this.mailServiceFactory.getMailService();
      mailService.sendEmailUsingTemplate(
        user.email,
        "otp-on-login",
        {
          solidAppName:
            this.settingService.getConfigValue<SolidCoreSetting>("appTitle"),
          solidAppWebsiteUrl:
            this.settingService.getConfigValue<SolidCoreSetting>(
              "solidAppWebsiteUrl",
            ),
          firstName: user.username,
          emailVerificationTokenOnLogin: user.emailVerificationTokenOnLogin,
          fullName: user.fullName ? user.fullName : user.username,
          companyLogoUrl: companyLogo,
        },
        this.settingService.getConfigValue<SolidCoreSetting>(
          "shouldQueueEmails",
        ),
        null,
        null,
        "user",
        user.id,
      );
    }
    if (loginType === PasswordlessLoginValidateWhatSources.MOBILE) {
      const templateParams = {
        solidAppName:
          this.settingService.getConfigValue<SolidCoreSetting>("appTitle"),
        otp: user.mobileVerificationTokenOnLogin,
        mobileVerificationTokenOnLogin: user.mobileVerificationTokenOnLogin,
        firstName: user.username,
        fullName: user.fullName ? user.fullName : user.username,
        companyLogoUrl: companyLogo,
      };

      const whatsappDestination = this.normalizeWhatsAppDestination(user.mobile);
      const gupshupTemplateAppName =
        process.env.COMMON_GUPSHUP_APP_NAME || "Gupshup";
      const whatsappTemplateId =
        this.settingService.getConfigValue<SolidCoreSetting>(
          "otpWhatsappTemplateId",
        ) || "common_otp";
      const whatsappIndependentEnabled =
        this.settingService.getConfigValue<SolidCoreSetting>(
          "otpWhatsappIndependentEnabled",
        ) !== false;

      let smsSent = false;
      let whatsappSent = false;
      let smsErrorMessage: string | undefined;
      let whatsappErrorMessage: string | undefined;

      this.logger.debug(
        `OTP LOGIN SMS send attempt: destination=${user.mobile}, whatsappDestination=${whatsappDestination}`,
      );

      try {
        const smsService = this.smsFactory.getSmsService();
        await smsService.sendSMSUsingTemplate(
          user.mobile,
          "otp-on-login",
          templateParams,
          false,
        );
        smsSent = true;
      } catch (smsError: any) {
        smsErrorMessage = smsError?.message;
        this.logger.warn(
          `OTP LOGIN SMS failed: destination=${user.mobile}, message=${smsErrorMessage}`,
        );
      }

      if (whatsappIndependentEnabled) {
        if (!whatsappDestination) {
          whatsappErrorMessage = "Normalized WhatsApp destination is empty";
          this.logger.error(
            `OTP LOGIN WhatsApp skipped: destination=${user.mobile}, message=${whatsappErrorMessage}`,
          );
        } else {
          this.logger.debug(
            `OTP LOGIN WhatsApp send attempt: destination=${user.mobile}, whatsappDestination=${whatsappDestination}, templateId=${whatsappTemplateId}`,
          );
          try {
            await this.sendOtpToWhatsappProvider(
              whatsappDestination,
              String(whatsappTemplateId),
              String(gupshupTemplateAppName),
              String(templateParams.otp || ""),
            );
            whatsappSent = true;
            this.logger.log(
              `OTP LOGIN WhatsApp success: destination=${user.mobile}, whatsappDestination=${whatsappDestination}, templateId=${whatsappTemplateId}`,
            );
          } catch (waError: any) {
            whatsappErrorMessage = waError?.message;
            this.logger.error(
              `OTP LOGIN WhatsApp failed: destination=${user.mobile}, whatsappDestination=${whatsappDestination}, templateId=${whatsappTemplateId}, message=${whatsappErrorMessage}`,
            );
          }
        }
      }

      if (!smsSent && !whatsappSent) {
        throw new Error(
          `OTP LOGIN delivery failed on both channels. smsError=${smsErrorMessage || "unknown"}, whatsappError=${whatsappErrorMessage || "disabled/unknown"}`,
        );
      }
    }
  }

  async otpConfirmLogin(confirmSignInDto: OTPConfirmOTPDto) {
    const isPasswordlessRegistrationEnabled =
      await this.isPasswordlessRegistrationEnabled();
    if (!isPasswordlessRegistrationEnabled) {
      throw new BadRequestException(
        ERROR_MESSAGES.PASSWORDLESS_REGISTRATION_DISABLED,
      );
    }

    const { type, identifier, otp } = confirmSignInDto;
    if (
      type !== PasswordlessLoginValidateWhatSources.EMAIL &&
      type !== PasswordlessLoginValidateWhatSources.MOBILE
    ) {
      throw new BadRequestException(ERROR_MESSAGES.INVALID_VERIFICATION_TYPE);
    }

    const user = await this.findUserForLogin(type, identifier, {
      withRoles: true,
    });
    this.checkAccountBlocked(user);
    const dummyOtp = this.getDummyOtpForUser(user);

    if (dummyOtp) {
      if (otp !== dummyOtp) {
        throw new UnauthorizedException(ERROR_MESSAGES.INVALID_OTP);
      }
      await this.runLoginExtensions(user, {
        channel: LoginExtensionChannel.OTP,
      });
      return this.buildLoginTokenResponse(user);
    }

    try {
      this.validateLoginOtp(user, otp, type);
    } catch (e) {
      await this.incrementFailedAttempts(user);
      throw e;
    }

    await this.clearLoginOtp(user, type);
    // Reset before the chain runs, matching signIn: failedLoginAttempts counts
    // attempts against the *credential*, and the OTP was correct. A denial from
    // an external system is not a wrong OTP and must not leave the counter up.
    await this.resetFailedAttempts(user);
    await this.runLoginExtensions(user, {
      channel: LoginExtensionChannel.OTP,
    });
    await this.userActivityHistoryService.logEvent("login", user);
    return this.buildLoginTokenResponse(user);
  }

  private validateLoginOtp(
    user: User,
    otp: string,
    type: PasswordlessLoginValidateWhatSources,
  ): void {
    const isEmail = type === PasswordlessLoginValidateWhatSources.EMAIL;
    const token = isEmail
      ? user.emailVerificationTokenOnLogin
      : user.mobileVerificationTokenOnLogin;
    const expiresAt = isEmail
      ? user.emailVerificationTokenOnLoginExpiresAt
      : user.mobileVerificationTokenOnLoginExpiresAt;

    if (token !== otp) {
      throw new UnauthorizedException(ERROR_MESSAGES.INVALID_OTP);
    }
    if (expiresAt < new Date()) {
      throw new UnauthorizedException(ERROR_MESSAGES.OTP_EXPIRED);
    }
  }

  private async clearLoginOtp(
    user: User,
    type: PasswordlessLoginValidateWhatSources,
  ): Promise<void> {
    if (type === PasswordlessLoginValidateWhatSources.EMAIL) {
      const verifiedAt = new Date();
      user.emailVerifiedOnLoginAt = verifiedAt;
      user.emailVerificationTokenOnLogin = null;
      user.emailVerificationTokenOnLoginExpiresAt = null;
      await this.userRepository.update(user.id, {
        emailVerifiedOnLoginAt: verifiedAt,
        emailVerificationTokenOnLogin: null,
        emailVerificationTokenOnLoginExpiresAt: null,
      });
    } else {
      const verifiedAt = new Date();
      user.mobileVerifiedOnLoginAt = verifiedAt;
      user.mobileVerificationTokenOnLogin = null;
      user.mobileVerificationTokenOnLoginExpiresAt = null;
      await this.userRepository.update(user.id, {
        mobileVerifiedOnLoginAt: verifiedAt,
        mobileVerificationTokenOnLogin: null,
        mobileVerificationTokenOnLoginExpiresAt: null,
      });
    }
  }

  private buildUserPayload(user: User) {
    const { id, username, email, mobile, lastLoginProvider } = user;
    const roles = user.roles.map((role) => role.name);
    return { id, username, email, mobile, lastLoginProvider, roles };
  }

  private async buildLoginTokenResponse(user: User) {
    const { accessToken, refreshToken } = await this.generateTokens(user);
    return { accessToken, refreshToken, user: this.buildUserPayload(user) };
  }

  async changePassword(
    changePasswordDto: ChangePasswordDto,
    activeUser: ActiveUserData,
  ) {
    const user = await this.userRepository.findOne({
      where: { id: changePasswordDto.id },
    });
    if (!user) {
      throw new NotFoundException(ERROR_MESSAGES.USER_NOT_FOUND);
    }

    if (!user.active) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_INACTIVE);
    }

    // 2. Validate if user has used a provider which is "local", only then it makes sense for us to initiate the forgot password routine.
    if (user.lastLoginProvider !== "local") {
      throw new BadRequestException(ERROR_MESSAGES.NON_LOCAL_PROVIDER);
    }

    // Check if ID's match
    if (!(user.id === activeUser.sub)) {
      throw new BadRequestException(ERROR_MESSAGES.USER_ID_MISMATCH);
    }

    // Check if username's match
    if (!(user.username === activeUser.username)) {
      throw new BadRequestException(ERROR_MESSAGES.USERNAME_MISMATCH);
    }

    // Check if old password is matching.
    const isEqual = await this.hashingService.compare(
      changePasswordDto.currentPassword,
      user.password,
      user.passwordSchemeVersion,
    );
    if (!isEqual) {
      throw new UnauthorizedException(
        ERROR_MESSAGES.INCORRECT_CURRENT_PASSWORD,
      );
    }

    // On forced password change, disallow saving the same password again (except for sa).
    if (user.forcePasswordChange && user.username !== "sa") {
      const isSameAsCurrent = await this.hashingService.compare(
        changePasswordDto.newPassword,
        user.password,
        user.passwordSchemeVersion,
      );
      if (isSameAsCurrent) {
        throw new BadRequestException(ERROR_MESSAGES.PASSWORD_REUSED);
      }
    }

    // Update Password
    const pwdData = await this.userService.hashPassword(
      changePasswordDto.newPassword,
    );
    user.password = changePasswordDto.newPassword;

    user.password = pwdData.password;
    user.passwordScheme = pwdData.passwordScheme;
    user.passwordSchemeVersion = pwdData.passwordSchemeVersion;
    // Everytime the user changes the password we reset the forcePasswordChange flag back to false.
    user.forcePasswordChange = false;

    await this.userRepository.save(user);

    return true;
  }

  // generate uuid token for forgot password
  private async generateForgotPasswordToken(user?: User) {
    const expiryTime = new Date();
    const forgotPasswordVerificationTokenExpiry =
      this.settingService.getConfigValue<SolidCoreSetting>(
        "forgotPasswordVerificationTokenExpiry",
      );
    const dummyOtp = this.getDummyOtpForUser(user);
    expiryTime.setMinutes(
      expiryTime.getMinutes() + forgotPasswordVerificationTokenExpiry,
    );

    return {
      token: dummyOtp ? dummyOtp : uuidv4(),
      expiresAt: expiryTime,
    };
  }

  async initiateForgotPassword(
    initiateForgotPasswordDto: InitiateForgotPasswordDto,
  ) {
    // Steps / Algorithm:
    // 1. Identify the user using the specified "username", if not found exit.
    // const user = await this.userRepository.findOne({
    //     where: { username: initiateForgotPasswordDto.username, }
    // });
    const user = await this.resolveUser(
      initiateForgotPasswordDto.username,
      initiateForgotPasswordDto.email,
    );

    let isValidUser = true; // Instead of throwing exceptions we will simply return success message, this is to avoid user enumeration attacks.
    if (!user) {
      isValidUser = false;
      // throw new NotFoundException(ERROR_MESSAGES.INVALID_CREDENTIALS);
    }
    if (isValidUser && !user?.active) {
      isValidUser = false;
      // throw new UnauthorizedException(ERROR_MESSAGES.INVALID_CREDENTIALS);
    }

    // 2. Validate if user has used a provider which is "local", only then it makes sense for us to initiate the forgot password routine.
    if (isValidUser && user?.lastLoginProvider !== "local") {
      isValidUser = false;
      // throw new BadRequestException(ERROR_MESSAGES.INVALID_CREDENTIALS);
    }

    // 3. Generate a 6 digit validation token, we send this token to the user over their email & mobile number (controlled using configuration).
    // 4. Save this validation token in new fields on the user record.
    if (isValidUser) {
      const { token, expiresAt } = await this.generateForgotPasswordToken(user);
      user.verificationTokenOnForgotPassword = token;
      user.verificationTokenOnForgotPasswordExpiresAt = expiresAt;
      await this.userRepository.save(user);
      await this.notifyUserOnForgotPassword(user);
    }

    // 5. Return.
    return {
      status: "success",
      message: SUCCESS_MESSAGES.FORGOT_PASSWORD_TOKEN_SENT,
      error: "",
      errorCode: "",
      data: {
        user: {
          email: user?.email,
          // mobile: user.mobile,
          // username: user.username,
        },
      },
    };
  }

  private async notifyUserOnForgotPassword(user: User) {
    const companyLogo = await this.getCompanyLogo();

    const forgotPasswordSendVerificationTokenOn =
      this.settingService.getConfigValue<SolidCoreSetting>(
        "forgotPasswordSendVerificationTokenOn",
      );

    if (
      forgotPasswordSendVerificationTokenOn ==
      ForgotPasswordSendVerificationTokenOn.EMAIL
    ) {
      const mailService = this.mailServiceFactory.getMailService();
      mailService.sendEmailUsingTemplate(
        user.email,
        "forgot-password",
        {
          solidAppName:
            this.settingService.getConfigValue<SolidCoreSetting>("appTitle"),
          solidAppWebsiteUrl:
            this.settingService.getConfigValue<SolidCoreSetting>(
              "solidAppWebsiteUrl",
            ),
          firstName: user.username,
          fullName: user.fullName,
          // TODO: Need to prefix this with the page url where the forgot password page will open up.
          passwordResetLink: `${this.settingService.getConfigValue<SolidCoreSetting>("frontendForgotPasswordPageUrl")}?token=${user.verificationTokenOnForgotPassword}`,
          companyLogoUrl: companyLogo,
        },
        this.settingService.getConfigValue<SolidCoreSetting>(
          "shouldQueueEmails",
        ),
        null,
        null,
        "user",
        user.id,
      );
    }
    // Assuming all users do not have mobile as mandatory.
    if (
      forgotPasswordSendVerificationTokenOn ==
      ForgotPasswordSendVerificationTokenOn.MOBILE &&
      user.mobile
    ) {
      const smsService = this.smsFactory.getSmsService();
      smsService.sendSMSUsingTemplate(
        user.mobile,
        "forgot-password",
        {
          solidAppName:
            this.settingService.getConfigValue<SolidCoreSetting>("appTitle"),
          otp: user.verificationTokenOnForgotPassword,
          verificationTokenOnForgotPassword:
            user.verificationTokenOnForgotPassword,
          firstName: user.username,
          companyLogoUrl: companyLogo,
        },
        this.settingService.getConfigValue<SolidCoreSetting>("shouldQueueSms"),
      );
    }
  }

  async confirmForgotPassword(
    confirmForgotPasswordDto: ConfirmForgotPasswordDto,
  ) {
    return this.dataSource.transaction(async (m) => {
      // Resolve the user id first (by username/email), but DON'T check the token in JS.
      const user = await this.resolveUserByVerificationToken(
        confirmForgotPasswordDto.verificationToken,
      );
      if (!user) throw new UnauthorizedException("Invalid verification token");
      if (user.lastLoginProvider !== "local")
        throw new UnauthorizedException(ERROR_MESSAGES.INVALID_CREDENTIALS);
      if (!user.active) throw new UnauthorizedException("User is inactive");

      // 1) Atomically consume the token (only one request can succeed)
      const { affected } = await m
        .createQueryBuilder()
        .update(User)
        .set({
          forgotPasswordConfirmedAt: () => "NOW()",
          verificationTokenOnForgotPassword: () => "NULL",
          verificationTokenOnForgotPasswordExpiresAt: () => "NULL",
        })
        .where("id = :id", { id: user.id })
        .andWhere("verificationTokenOnForgotPassword = :token", {
          token: confirmForgotPasswordDto.verificationToken,
        })
        .andWhere("verificationTokenOnForgotPasswordExpiresAt > NOW()")
        .execute();

      if (affected !== 1) {
        // Token invalid/expired/already used (or a parallel call already consumed it)
        throw new UnauthorizedException(ERROR_MESSAGES.INVALID_CREDENTIALS);
      }

      // 2) Now update the password & history (still inside the same transaction)
      const pwdHash = await this.hashingService.hash(
        confirmForgotPasswordDto.password,
      );
      const pwdScheme = this.hashingService.name(); // e.g. bcrypt
      const pwdSchemeVersion = this.hashingService.currentVersion(); // e.g. 1, 2, 3 ...

      // Check reuse with your existing method (ensure it looks at hashes).
      await m.getRepository(User).update(
        { id: user.id },
        {
          password: pwdHash,
          passwordScheme: pwdScheme,
          passwordSchemeVersion: pwdSchemeVersion,
        },
      );
      await this.notifyUserOnPasswordChanged(user);

      return {
        status: "success",
        message: SUCCESS_MESSAGES.FORGOT_PASSWORD_CONFIRMED,
        error: "",
        errorCode: "",
        data: {},
      };
    });
  }

  private async notifyUserOnPasswordChanged(user: User) {
    const companyLogo = await this.getCompanyLogo();
    const forgotPasswordSendVerificationTokenOn =
      this.settingService.getConfigValue<SolidCoreSetting>(
        "forgotPasswordSendVerificationTokenOn",
      );

    if (
      forgotPasswordSendVerificationTokenOn ==
      ForgotPasswordSendVerificationTokenOn.EMAIL
    ) {
      const mailService = this.mailServiceFactory.getMailService();
      mailService.sendEmailUsingTemplate(
        user.email,
        "password-changed",
        {
          solidAppName:
            this.settingService.getConfigValue<SolidCoreSetting>("appTitle"),
          solidAppWebsiteUrl:
            this.settingService.getConfigValue<SolidCoreSetting>(
              "solidAppWebsiteUrl",
            ),
          email: user.email,
          firstName: user.username,
          fullName: user.fullName,
          // TODO: Need to prefix this with the page url where the forgot password page will open up.
          passwordResetLink: `${this.settingService.getConfigValue<SolidCoreSetting>("frontendForgotPasswordPageUrl")}?token=${user.verificationTokenOnForgotPassword}`,
          companyLogoUrl: companyLogo,
        },
        this.settingService.getConfigValue<SolidCoreSetting>(
          "shouldQueueEmails",
        ),
        null,
        null,
        "user",
        user.id,
      );
    }
    // Assuming all users do not have mobile as mandatory.
    if (
      forgotPasswordSendVerificationTokenOn ==
      ForgotPasswordSendVerificationTokenOn.MOBILE &&
      user.mobile
    ) {
      const smsService = this.smsFactory.getSmsService();
      smsService.sendSMSUsingTemplate(
        user.mobile,
        "forgot-password",
        {
          solidAppName:
            this.settingService.getConfigValue<SolidCoreSetting>("appTitle"),
          otp: user.verificationTokenOnForgotPassword,
          verificationTokenOnForgotPassword:
            user.verificationTokenOnForgotPassword,
          firstName: user.username,
          companyLogoUrl: companyLogo,
        },
        this.settingService.getConfigValue<SolidCoreSetting>("shouldQueueSms"),
      );
    }
  }

  /**
   * @param deviceId optional stable per-device identifier. Supplied by callers
   * that own a device credential; otherwise a key is minted per login so that
   * clients with no device concept (the web UI) still get their own bucket
   * instead of sharing - and evicting - one.
   */
  async generateTokens(user: User, deviceId?: string) {
    const sessionId = this.shouldPreventConcurrentLogins()
      ? randomUUID()
      : undefined;
    if (sessionId) {
      await this.activeSessionStorage.setActiveSession(user.id, sessionId);
    } else {
      await this.activeSessionStorage.clearActiveSession(user.id);
    }

    // Mutually exclusive with sessionId by construction: per-device buckets
    // exist only when preventConcurrentLogins is off, sessionId only when it
    // is on.
    const deviceKey = this.refreshTokenIdsStorage.areConcurrentLoginsAllowed()
      ? deviceId ?? randomUUID()
      : undefined;

    const [accessToken, refreshToken] = await Promise.all([
      await this.generateAccessToken(user, sessionId, deviceKey),
      await this.generateRefreshToken(user, undefined, deviceKey),
    ]);

    return {
      accessToken,
      refreshToken,
    };
  }

  async generatePortalAccessToken(user: User, apiKeyId: number, expiresIn: number) {
    return this.signToken<Partial<ActiveUserData>>(user.id, expiresIn, {
      username: user.username,
      email: user.email,
      roles: user.roles.map((role) => role.name),
      portalApiKeyId: apiKeyId,
    });
  }

  async generateAccessToken(user: User, sessionId?: string, deviceKey?: string) {
    // const userRoleNames = user.roles.map((role) => role.name).join(';')
    const userRoleNames = user.roles.map((role) => role.name);
    const resolvedSessionId = this.shouldPreventConcurrentLogins()
      ? sessionId ?? (await this.activeSessionStorage.getActiveSession(user.id))
      : undefined;

    const accessTokenTtl =
      this.settingService.getConfigValue<SolidCoreSetting>("accessTokenTtl");
    const accessToken = await this.signToken<Partial<ActiveUserData>>(
      user.id,
      accessTokenTtl,
      {
        username: user.username,
        email: user.email,
        roles: userRoleNames,
        ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
        // Carried so that bearer-authenticated endpoints which need this
        // session's refresh token - generateSsoCode, me - can locate its
        // bucket. The refresh token is not available to them.
        ...(deviceKey ? { deviceKey } : {}),
      },
    );

    return accessToken;
  }

  async generateRefreshToken(
    user: User,
    previousRefreshToken?: string,
    deviceKey?: string,
  ) {
    const refreshTokenId = randomUUID();
    const refreshTokenTtl =
      this.settingService.getConfigValue<SolidCoreSetting>("refreshTokenTtl");

    // Only per-device tokens carry an epoch - it is what makes bulk
    // invalidation possible without enumerating buckets. Single-slot tokens
    // are invalidated by deleting their one key.
    const epoch = deviceKey
      ? await this.refreshTokenIdsStorage.getEpoch(user.id)
      : undefined;

    const refreshToken = await this.signToken(user.id, refreshTokenTtl, {
      refreshTokenId,
      ...(deviceKey ? { deviceKey } : {}),
      ...(epoch !== undefined ? { epoch } : {}),
    });

    // store the refresh token id in the redis storage.
    await this.refreshTokenIdsStorage.insert(
      user.id,
      refreshToken,
      previousRefreshToken,
      deviceKey,
    );

    return refreshToken;
  }

  async refreshTokens(refreshTokenDto: RefreshTokenDto) {
    try {
      const secret =
        this.settingService.getConfigValue<SolidCoreSetting>("secret");
      const audience =
        this.settingService.getConfigValue<SolidCoreSetting>("audience");
      const issuer =
        this.settingService.getConfigValue<SolidCoreSetting>("issuer");

      // deviceKey/epoch are absent on tokens issued before per-device sessions,
      // and on tokens issued while preventConcurrentLogins is on. That absence
      // is the signal the storage layer branches on - no request-body change
      // and no client change is needed to carry it.
      const { sub, deviceKey, epoch } = await this.jwtService.verifyAsync<
        Pick<ActiveUserData, "sub"> & {
          refreshTokenId: string;
          deviceKey?: string;
          epoch?: number;
        }
      >(refreshTokenDto.refreshToken, {
        secret,
        audience,
        issuer,
      });
      // const user = await this.userRepository.findOneByOrFail({ id: sub });
      const user = await this.userRepository.findOne({
        where: {
          id: sub,
        },
        relations: {
          roles: true,
        },
      });
      if (!user || !await isLoginActive(this.userRepository.manager, user.id, deviceKey)) {
        throw new UnauthorizedException(ERROR_MESSAGES.SESSION_INVALID);
      }

      // TODO: Replace the if else condition below with a call to validateAndRotate - Done
      // const isValid = await this.refreshTokenIdsStorage.validate(user.id, refreshTokenId);
      // if (isValid) {
      //     // Refresh token rotation.
      //     await this.refreshTokenIdsStorage.invalidate(user.id);
      // } else {
      //     throw new Error('Refresh token is invalid');
      // }

      const rotated = await this.refreshTokenIdsStorage.validateAndRotate(
        user,
        refreshTokenDto.refreshToken,
        { deviceKey, epoch },
      );

      await this.userActivityHistoryService.logEvent("tokenRefreshed", user);

      return {
        // The rotated key, not the incoming one: a session migrating out of the
        // pre-deploy single slot is assigned a bucket here, and the new access
        // token has to name the same one.
        accessToken: await this.generateAccessToken(
          user,
          undefined,
          rotated.deviceKey,
        ),
        refreshToken: rotated.refreshToken,
      };
    } catch (err: any) {
      if (err instanceof InvalidatedRefreshTokenError) {
        // Take action: notify user that his refresh token might have been stolen?
        throw new UnauthorizedException(ERROR_MESSAGES.ACCESS_DENIED);
      }

      throw new UnauthorizedException(ERROR_MESSAGES.SESSION_EXPIRED);
    }
  }

  private async signToken<T>(userId: number, expiresIn: number, payload?: T) {
    const audience =
      this.settingService.getConfigValue<SolidCoreSetting>("audience");
    const issuer =
      this.settingService.getConfigValue<SolidCoreSetting>("issuer");
    const secret =
      this.settingService.getConfigValue<SolidCoreSetting>("secret");

    return await this.jwtService.signAsync(
      {
        sub: userId,
        ...payload,
      },
      {
        audience,
        issuer,
        secret,
        expiresIn,
      },
    );
  }

  // PROVIDER SPECIFIC CODE
  async validateUserUsingGoogle(user: User) {
    try {
      // Make API call to Google OAuth service to fetch user profile
      const response = await this.httpService.axiosRef.get(
        `https://www.googleapis.com/oauth2/v1/userinfo?alt=json&access_token=${user.googleAccessToken}`,
      );
      const userProfile = response.data;

      // Ensure the fetched profile email & provider Id match the ones we have stored in the database earlier.
      if (
        userProfile.email === user.email &&
        userProfile.id === user.googleId
      ) {
        // TODO: remove the access code both from the database.
        return userProfile;
      } else {
        throw new UnauthorizedException(ERROR_MESSAGES.INVALID_USER_PROFILE);
      }
    } catch (error: any) {
      throw new UnauthorizedException(
        ERROR_MESSAGES.GOOGLE_OAUTH_PROFILE_FETCH_FAILED,
      );
    }
  }

  async signInUsingGoogle(accessCode: string) {
    const user = await this.userRepository.findOne({
      where: {
        accessCode: accessCode,
      },
      relations: {
        roles: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_NOT_FOUND);
    }
    this.checkAccountBlocked(user);

    try {
      await this.validateUserUsingGoogle(user);
    } catch (e) {
      await this.incrementFailedAttempts(user);
      throw e;
    }

    await this.resetFailedAttempts(user);
    const tokens = await this.generateTokens(user);
    return {
      user: {
        email: user.email,
        mobile: user.mobile,
        username: user.username,
        // forcePasswordChange: user.forcePasswordChange,
        id: user.id,
        roles: user.roles.map((role) => role.name),
      },
      ...tokens,
    };
  }

  async validateUserUsingFacebook(user: User) {
    if (!user.facebookAccessToken || !user.facebookId) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_NOT_FOUND);
    }

    try {
      const response = await this.httpService.axiosRef.get(
        `https://graph.facebook.com/me`,
        {
          params: { fields: "id,name,email" },
          headers: {
            Authorization: `Bearer ${user.facebookAccessToken}`,
          },
        },
      );
      const userProfile = response.data;

      if (
        userProfile.id === user.facebookId &&
        (!user.email || !userProfile.email || userProfile.email === user.email)
      ) {
        return userProfile;
      } else {
        throw new UnauthorizedException(ERROR_MESSAGES.INVALID_USER_PROFILE);
      }
    } catch (error: any) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException(ERROR_MESSAGES.USER_NOT_FOUND);
    }
  }

  async signInUsingFacebook(accessCode: string) {
    const user = await this.userRepository.findOne({
      where: {
        accessCode: accessCode,
      },
      relations: {
        roles: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_NOT_FOUND);
    }
    this.checkAccountBlocked(user);

    try {
      await this.validateUserUsingFacebook(user);
    } catch (e) {
      await this.incrementFailedAttempts(user);
      throw e;
    }

    await this.resetFailedAttempts(user);
    const tokens = await this.generateTokens(user);
    return {
      user: {
        email: user.email,
        mobile: user.mobile,
        username: user.username,
        id: user.id,
        roles: user.roles.map((role) => role.name),
      },
      ...tokens,
    };
  }

  async validateUserUsingMicrosoft(user: User) {
    try {
      const response = await this.httpService.axiosRef.get(
        `https://graph.microsoft.com/v1.0/me`,
        {
          headers: {
            Authorization: `Bearer ${user.microsoftAccessToken}`,
          },
        },
      );
      const userProfile = response.data;
      const profileEmail = userProfile.mail || userProfile.userPrincipalName;

      if (
        userProfile.id === user.microsoftId &&
        (!user.email || profileEmail === user.email)
      ) {
        return userProfile;
      } else {
        throw new UnauthorizedException(ERROR_MESSAGES.INVALID_USER_PROFILE);
      }
    } catch (error: any) {
      throw new UnauthorizedException("Microsoft OAuth profile fetch failed");
    }
  }

  async signInUsingMicrosoft(accessCode: string) {
    const user = await this.userRepository.findOne({
      where: {
        accessCode: accessCode,
      },
      relations: {
        roles: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_NOT_FOUND);
    }
    this.checkAccountBlocked(user);

    try {
      await this.validateUserUsingMicrosoft(user);
    } catch (e) {
      await this.incrementFailedAttempts(user);
      throw e;
    }

    await this.resetFailedAttempts(user);
    const tokens = await this.generateTokens(user);
    return {
      user: {
        email: user.email,
        mobile: user.mobile,
        username: user.username,
        id: user.id,
        roles: user.roles.map((role) => role.name),
      },
      ...tokens,
    };
  }

  async validateUserUsingMicrosoftActiveDirectory(user: User) {
    if (
      !user.microsoftActiveDirectoryAccessToken ||
      !user.microsoftActiveDirectoryId
    ) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_NOT_FOUND);
    }

    try {
      const response = await this.httpService.axiosRef.get(
        `https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName`,
        {
          headers: {
            Authorization: `Bearer ${user.microsoftActiveDirectoryAccessToken}`,
          },
        },
      );
      const userProfile = response.data;
      const profileEmail = (userProfile.mail || userProfile.userPrincipalName)
        ?.trim()
        .toLowerCase();
      const userEmail = user.email?.trim().toLowerCase();

      if (
        userProfile.id === user.microsoftActiveDirectoryId &&
        (!userEmail || profileEmail === userEmail)
      ) {
        return userProfile;
      } else {
        throw new UnauthorizedException(ERROR_MESSAGES.INVALID_USER_PROFILE);
      }
    } catch (error: any) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }

      throw new UnauthorizedException(
        ERROR_MESSAGES.MICROSOFT_ACTIVE_DIRECTORY_OAUTH_PROFILE_FETCH_FAILED,
      );
    }
  }

  async signInUsingMicrosoftActiveDirectory(accessCode: string) {
    const user = await this.userRepository.findOne({
      where: {
        accessCode: accessCode,
      },
      relations: {
        roles: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_NOT_FOUND);
    }
    this.checkAccountBlocked(user);

    try {
      await this.validateUserUsingMicrosoftActiveDirectory(user);
    } catch (e) {
      await this.incrementFailedAttempts(user);
      throw e;
    }

    await this.resetFailedAttempts(user);
    const tokens = await this.generateTokens(user);
    return {
      user: {
        email: user.email,
        mobile: user.mobile,
        username: user.username,
        id: user.id,
        roles: user.roles.map((role) => role.name),
      },
      ...tokens,
    };
  }

  async signInUsingApple(accessCode: string) {
    const user = await this.userRepository.findOne({
      where: {
        accessCode: accessCode,
      },
      relations: {
        roles: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException(ERROR_MESSAGES.USER_NOT_FOUND);
    }
    this.checkAccountBlocked(user);

    // Apple OAuth token validation is typically handled by the strategy itself
    // as it involves verifying the JWT idToken.
    // If we want to re-verify here, we'd need to verify the appleAccessToken or idToken.
    // For now, we follow the pattern of trust in the accessCode generated after successful strategy validation.

    await this.resetFailedAttempts(user);
    const tokens = await this.generateTokens(user);
    return {
      user: {
        email: user.email,
        mobile: user.mobile,
        username: user.username,
        id: user.id,
        roles: user.roles.map((role) => role.name),
      },
      ...tokens,
    };
  }

  private async isPasswordlessRegistrationEnabled() {
    // return this.settingService.getConfigValue<SolidCoreSetting>('passwordlessRegistration');
    return this.settingService.getConfigValue<SolidCoreSetting>(
      "passwordLessAuth",
    );
  }

  private shouldPreventConcurrentLogins(): boolean {
    return (
      this.settingService.getConfigValue<SolidCoreSetting>(
        "preventConcurrentLogins",
      ) === true
    );
  }

  private checkAccountBlocked(user: User): void {
    const maxFailedAttempts =
      this.settingService.getConfigValue<SolidCoreSetting>(
        "maxFailedLoginAttempts",
      ) as number;
    if (
      maxFailedAttempts > 0 &&
      user.failedLoginAttempts >= maxFailedAttempts
    ) {
      throw new ForbiddenException(ERROR_MESSAGES.ACCOUNT_BLOCKED);
    }
  }

  private async incrementFailedAttempts(user: User): Promise<void> {
    const nextFailedAttempts = (user.failedLoginAttempts ?? 0) + 1;
    user.failedLoginAttempts = nextFailedAttempts;
    await this.userRepository.update(user.id, {
      failedLoginAttempts: nextFailedAttempts,
    });
  }

  private async resetFailedAttempts(user: User): Promise<void> {
    if (user.failedLoginAttempts === 0) return;
    user.failedLoginAttempts = 0;
    await this.userRepository.update(user.id, { failedLoginAttempts: 0 });
  }

  //FIXME - Pending implementation
  // async logout() {
  //     // const user = this.request.user; //TODO: // Access the user from the execution context

  //     // Invalidate the refresh token
  //     // await this.refreshTokenIdsStorage.invalidate(user.id);
  // }
  async logout(refreshToken: string, allDevices = false) {
    try {
      const payload = await this.verifyRefreshTokenForLogout(refreshToken);

      // Nothing verifiable to act on: forged, malformed, or signed with another
      // secret. Acting on an unauthenticated `sub` is exactly the hole this
      // closes - the route is @Public(), so a decoded-but-unverified token let
      // anyone log out an arbitrary user. Report success either way: logout
      // must be safe to call blindly from a client error path, and a 401/200
      // split here would leak whether a token string is genuine (RFC 7009 §2.2
      // takes the same position for revocation endpoints).
      if (!payload?.sub) {
        this.logger.warn("logout called with an unverifiable refresh token");
        return { message: SUCCESS_MESSAGES.LOGOUT_SUCCESS };
      }

      const userId = payload.sub;

      if (allDevices) {
        // Deliberately not gated on session ownership: "log out everywhere"
        // treats any verifiable refresh token as sufficient authority, which is
        // what invalidateAll already accepts.
        await this.refreshTokenIdsStorage.invalidateAll(userId);
        await this.accessTokenDenylist.revokeAllForUser(userId);
      } else if (await this.ownsLiveSession(userId, payload, refreshToken)) {
        // Scoped to the bucket this token belongs to, so signing out on one
        // device leaves the others alive. A token with no deviceKey names the
        // single slot, which is the same key as before.
        await this.refreshTokenIdsStorage.invalidate(userId, payload.deviceKey);
        await this.accessTokenDenylist.revokeSession(
          userId,
          await this.resolveRevocationKey(userId, payload),
        );
        await this.activeSessionStorage.clearActiveSession(userId);
      } else {
        // The token names a session that is already gone - superseded by a
        // newer login into the same bucket. Acting on it would destroy the
        // session that replaced it. Nothing to do, but log it: the failure is
        // otherwise invisible, and a cluster of these means clients are losing
        // token state and their logouts are no-ops.
        this.logger.warn(
          `logout: refresh token does not match the live session for user ${userId}; nothing invalidated`,
        );
      }

      const user = await this.userRepository.findOne({
        where: {
          id: userId,
        },
      });
      // Log logout event
      if (user) {
        await this.userActivityHistoryService.logEvent("logout", user);
      }

      return { message: SUCCESS_MESSAGES.LOGOUT_SUCCESS };
    } catch (err: any) {
      // JWT problems no longer reach here - verifyRefreshTokenForLogout
      // swallows them - so this is left for genuine infrastructure failures
      // (cache or database unavailable), where a 500 is the correct answer.
      throw err instanceof UnauthorizedException ||
        err instanceof InternalServerErrorException
        ? err
        : new InternalServerErrorException(ERROR_MESSAGES.LOGOUT_FAILED);
    }
  }

  /**
   * Whether this refresh token belongs to the session that currently occupies
   * its bucket.
   *
   * A per-device bucket holds exactly one session - deviceKey is a fresh
   * randomUUID per login - so a token carrying one is that session by
   * construction and needs no further proof. Only the bare `user-<id>` bucket
   * is shared across logins (preventConcurrentLogins on, or a pre-migration
   * token), and that is the sole case where a stale token can name a session
   * that has since been replaced. Without this, a laptop whose session was
   * superseded by a phone login would, on logging out, destroy the phone's
   * session instead of its own.
   *
   * Matches current OR previous, and deliberately does not consult
   * isWithinGraceWindow: that window governs whether a rotated-out token may
   * still be exchanged, whereas the question here is only which session the
   * token belongs to - which stays true however long ago it rotated.
   *
   * Missing state means it owns nothing. Safe, because the refresh state and
   * active-session entry share one cache: if the state is gone the session
   * entry is too, so the actions being skipped were no-ops anyway.
   */
  private async ownsLiveSession(
    userId: number,
    payload: { deviceKey?: string },
    refreshToken: string,
  ): Promise<boolean> {
    if (payload.deviceKey) {
      return true;
    }

    const state =
      await this.refreshTokenIdsStorage.getCurrentRefreshTokenState(userId);
    return (
      state?.currentRefreshToken === refreshToken ||
      (!!state?.previousRefreshToken &&
        state.previousRefreshToken === refreshToken)
    );
  }

  /**
   * The key a session's access tokens are denylisted under. Mirrors how the
   * access token itself is stamped: deviceKey while concurrent logins are
   * allowed, sessionId while they are not - and in the latter case only one
   * session exists, so the recorded active session IS this session's id.
   *
   * Must be read before clearActiveSession, which deletes the value it reads.
   */
  private async resolveRevocationKey(
    userId: number,
    payload: { deviceKey?: string },
  ): Promise<string | undefined> {
    return (
      payload.deviceKey ??
      (await this.activeSessionStorage.getActiveSession(userId))
    );
  }

  /**
   * Public seam for consuming projects that need a logout of their own shape -
   * for instance revoking the access token while deliberately leaving the
   * refresh token valid.
   *
   * Verifies the refresh token (signature/audience/issuer enforced, expiry
   * tolerated), confirms it owns the live session, and returns the key its
   * access tokens are denylisted under.
   *
   *   null                    - unverifiable: forged, malformed, or an access
   *                             token presented here
   *   revocationKey undefined - verified, but nothing safe to revoke: either a
   *                             superseded session, or no session key could be
   *                             resolved. userId is still returned so the caller
   *                             can log the event or call revokeAllForUser.
   *
   * logout() uses this same method, so the seam cannot silently rot.
   */
  async resolveSessionRevocationKey(
    refreshToken: string,
  ): Promise<{ userId: number; revocationKey?: string } | null> {
    const payload = await this.verifyRefreshTokenForLogout(refreshToken);
    if (!payload?.sub) {
      return null;
    }

    const userId = payload.sub;
    if (!(await this.ownsLiveSession(userId, payload, refreshToken))) {
      return { userId };
    }

    return {
      userId,
      revocationKey: await this.resolveRevocationKey(userId, payload),
    };
  }

  private async verifyRefreshTokenForLogout(
    refreshToken: string,
  ): Promise<{ sub: number; deviceKey?: string } | null> {
    try {
      const payload = await this.jwtService.verifyAsync(refreshToken, {
        secret: this.settingService.getConfigValue<SolidCoreSetting>("secret"),
        audience:
          this.settingService.getConfigValue<SolidCoreSetting>("audience"),
        issuer: this.settingService.getConfigValue<SolidCoreSetting>("issuer"),
        // Signature, audience and issuer are still enforced; only `exp` is
        // tolerated. An expired session must still be able to log out - the
        // previous jwtService.decode() allowed that, and a plain verifyAsync
        // would throw TokenExpiredError, which the catch above would turn into
        // a 500 on an ordinary sign-out.
        ignoreExpiration: true,
      });

      // Access and refresh tokens share secret, audience and issuer, so only
      // this claim distinguishes them. Reject an access token presented here.
      return payload?.refreshTokenId ? payload : null;
    } catch {
      return null; // bad signature or malformed
    }
  }

  async activateUser(userId: number) {
    const user = await this.userService.findOne(userId, {});
    if (!user) {
      throw new NotFoundException(ERROR_MESSAGES.USER_NOT_FOUND);
    }
    user.active = true;
    await this.userRepository.save(user);
  }

  async me(activeUser: ActiveUserData) {
    const user = await this.userRepository.findOne({
      where: {
        id: activeUser.sub,
      },
      relations: {
        roles: true,
      },
    });

    // const tokens = await this.generateTokens(user);

    // Get the refresh token for a user from refresh token storage. The bucket
    // is named by the access token's own deviceKey claim; absent for
    // single-slot sessions, which resolves to the same key as before.
    const refreshTokenState = activeUser.portalApiKeyId
      ? null
      : await this.refreshTokenIdsStorage.getCurrentRefreshTokenState(
        user.id,
        activeUser.deviceKey,
      );

    const response = {
      user: {
        email: user.email,
        mobile: user.mobile,
        username: user.username,
        // forcePasswordChange: user.forcePasswordChange,
        id: user.id,
        roles: user.roles.map((role) => role.name),
        // Lets the admin UI decide whether to show the SolidX Agent launcher
        // without calling the agent; the agent enforces the same permission.
        canUseAgent: !!activeUser.permissions?.includes("agent:invoke"),
      },
      // Null-guarded because the cache entry now carries a TTL: once it
      // expires - or after a logout followed by a call with a still-valid
      // access token - there is no state to read. Matches the existing
      // handling in generateSsoCode.
      refreshToken: refreshTokenState?.currentRefreshToken ?? null,
      // ...tokens
    };
    return response;
  }

  async generateSsoCode(
    activeUser: ActiveUserData,
    rawAccessToken: string,
  ): Promise<{ ssoCode: string }> {
    if (activeUser.portalApiKeyId) {
      throw new ForbiddenException('An embedded session cannot create an SSO session');
    }

    const refreshTokenState =
      await this.refreshTokenIdsStorage.getCurrentRefreshTokenState(
        activeUser.sub,
        activeUser.deviceKey,
      );
    if (!refreshTokenState?.currentRefreshToken) {
      throw new UnauthorizedException("No active session found");
    }
    const ssoCode = await this.ssoCodeStorage.generateCode(
      activeUser.sub,
      rawAccessToken,
      refreshTokenState.currentRefreshToken,
    );
    return { ssoCode };
  }

  async exchangeSsoCode(code: string) {
    const { userId, accessToken, refreshToken } =
      await this.ssoCodeStorage.consumeCode(code);
    const user = await this.userRepository.findOne({
      where: { id: userId },
      relations: { roles: true },
    });
    if (!user) {
      throw new UnauthorizedException("User not found");
    }
    return { accessToken, refreshToken, user: this.buildUserPayload(user) };
  }
}

function parseUniqueConstraintError(detail: string): string {
  const match = detail.match(/Key \(([^)]+)\)=\(([^)]+)\) already exists\./);
  if (match) {
    const field = match[1];
    const value = match[2];
    const fieldMap: Record<string, string> = {
      username: "username",
      email: "email address",
      mobile: "mobile number",
      full_name_user_key: "full name",
    };
    const friendlyField = fieldMap[field] || field;
    return `A user with ${friendlyField} "${value}" already exists.`;
  }
  return detail;
}
