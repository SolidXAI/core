import { currentExternalActor } from '../helpers/external-connection-permissions';
import {
  BadRequestException,
  forwardRef,
  Inject,
  Injectable,
} from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { InjectEntityManager, InjectRepository } from "@nestjs/typeorm";
import { CRUDService } from "src/services/crud.service";
import { EntityManager, Repository } from "typeorm";
import type { SolidCoreSetting } from "src/services/settings/default-settings-provider.service";

import { OauthUserDto } from "../dtos/oauth-user-dto";
import { RoleMetadata } from "../entities/role-metadata.entity";
import { User } from "../entities/user.entity";
import { ActiveUserData } from "../interfaces/active-user-data.interface";
import { ERROR_MESSAGES } from "src/constants/error-messages";
import { SolidRegistry } from "src/helpers/solid-registry";
import { UserRepository } from "src/repository/user.repository";
import { RoleMetadataRepository } from "src/repository/role-metadata.repository";
import { HashingService } from "./hashing.service";

@Injectable()
export class UserService extends CRUDService<User> {
  private buildFacebookUsernameBase(name?: string): string {
    const normalized = (name || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    return normalized || "facebook_user";
  }

  private buildMicrosoftActiveDirectoryUsernameBase(
    email?: string,
    providerId?: string,
    name?: string,
  ): string {
    const source =
      email ||
      name ||
      (providerId ? `microsoft_active_directory_${providerId}` : "");
    const normalized = source
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9@._-]+/g, "_")
      .replace(/^_+|_+$/g, "");
    return normalized || "microsoft_active_directory_user";
  }

  private async resolveUniqueUsername(
    preferredUsername: string,
    // fallbackUsername: string,
  ): Promise<string> {
    let candidate = preferredUsername;
    let suffix = 0;

    while (await this.repo.findOne({ where: { username: candidate } })) {
      suffix += 1;
      candidate = `${preferredUsername}_${suffix}`;
    }

    if (candidate) {
      return candidate;
    }

    // return fallbackUsername;
  }

  constructor(
    readonly hashingService: HashingService,
    @InjectEntityManager()
    readonly entityManager: EntityManager,
    // @InjectRepository(User, 'default')
    readonly repo: UserRepository,
    @InjectRepository(User, "default")
    readonly nonSecurityRuleAwareRepo: Repository<User>,
    // @InjectRepository(RoleMetadata)
    // private readonly roleRepository: Repository<RoleMetadata>,
    private readonly roleRepository: RoleMetadataRepository,
    readonly moduleRef: ModuleRef,
  ) {
    super(entityManager, repo, "user", "solid-core", moduleRef);
  }

  override async delete(id: number, solidRequestContext: any = {}) {
    // Prevent user from deleting themselves
    if (solidRequestContext?.activeUser?.sub === id) {
      throw new BadRequestException(ERROR_MESSAGES.DELETE_SELF_NOT_ALLOWED);
    }

    // ✅ Proceed with the default deletion logic
    return super.delete(id, solidRequestContext);
  }

  override async deleteMany(
    ids: number[],
    solidRequestContext: any = {},
  ): Promise<any> {
    if (!ids || ids.length === 0) {
      throw new Error(ERROR_MESSAGES.DELETE_IDS_REQUIRED);
    }

    // ❌ If the active user is trying to delete themselves
    if (
      solidRequestContext?.activeUser?.sub &&
      ids.includes(solidRequestContext.activeUser.id)
    ) {
      throw new BadRequestException(ERROR_MESSAGES.DELETE_SELF_NOT_ALLOWED);
    }

    return super.deleteMany(ids, solidRequestContext);
  }

  /**
   * Resolves which entity a signup should build and which repository it should be
   * saved through.
   *
   * When `useProvider` is set and the app registered an `IExtensionUserCreationProvider`,
   * the provider builds the entity and owns the repository; otherwise a plain `User`
   * is saved through the base repository. The caller decides `useProvider` from its
   * `SignupIntent` - nothing here inspects the DTO.
   *
   * The registry is resolved lazily through `moduleRef` rather than injected, mirroring
   * `CRUDService.tryCreateAsExtensionUser`, to keep this off the DI graph that
   * AuthenticationService and CRUDService already form a cycle around.
   */
  async buildSignupTarget(
    dto: Record<string, any>,
    useProvider: boolean,
  ): Promise<{ entity: User; repo: Repository<User> }> {
    const provider = useProvider
      ? this.moduleRef
          .get(SolidRegistry, { strict: false })
          ?.getExtensionUserCreationProvider()
      : null;

    if (!provider) {
      return { entity: new User(), repo: this.repo };
    }

    return {
      entity: await provider.buildExtensionEntity(dto as any),
      repo: provider.repo as Repository<User>,
    };
  }

  /**
   * Asks the registered extension-user provider for role names, treating "no provider
   * registered" and "provider named none for this DTO" identically as [].
   *
   * The one place that actually calls `IExtensionUserCreationProvider.roles()`.
   * `resolveSelfRegistrationRoles` below and `AuthenticationService.resolveSignupRoles`'s
   * `Provider` branch both delegate here rather than each re-deriving "look up the
   * registry, call roles(), default to []". Lives on `UserService` - not on
   * `SolidRegistry`, which stays a pure lookup/storage layer for every provider kind it
   * holds - because `AuthenticationService` already injects `UserService` directly
   * (mirrors `buildSignupTarget`, and the DI cycle runs the other way: `UserService`
   * cannot inject `AuthenticationService` back).
   */
  resolveProviderRoles(dto: Record<string, any>): string[] {
    return (
      this.moduleRef
        .get(SolidRegistry, { strict: false })
        ?.getExtensionUserCreationProvider()
        ?.roles(dto as any) ?? []
    );
  }

  /**
   * Role names for a self-provisioning user, mirroring SignupIntent.SelfRegistration's
   * policy on the password/OTP paths: ask the extension-user provider first, and fall
   * back to the configured `defaultRole` when it names none - either because there is
   * no provider, or the provider declines to name any for this DTO.
   *
   * Safe to call for OAuth even though `OauthUserDto` carries no discriminator field:
   * a provider whose `roles()` requires one already needs to default it for public
   * register/OTP to work at all (see the extending-users docs), and once it does,
   * this resolves the same way automatically - there is no separate obligation OAuth
   * places on providers beyond what self-registration already requires.
   */
  private resolveSelfRegistrationRoles(dto: Record<string, any>): string[] {
    const roles = this.resolveProviderRoles(dto);
    if (roles.length) {
      return roles;
    }
    const defaultRole = this.settingService.getConfigValue<SolidCoreSetting>("defaultRole");
    return defaultRole ? [defaultRole] : [];
  }

  async findOneByEmail(email: string): Promise<User> {
    return await this.repo.findOne({
      where: {
        email: email,
      },
      relations: {},
    });
    // if (!entity) {
    //     throw new NotFoundException(`user with email #${email} not found`);
    // }
    // return entity;
  }

  async findOneByAccessCode(accessCode: string): Promise<User> {
    return await this.repo.findOne({
      where: {
        accessCode: accessCode,
      },
      relations: {},
    });
  }

  async findOneByUsername(username: string): Promise<User> {
    return await this.repo.findOne({
      where: {
        username: username,
      },
      relations: {},
    });
    // if (!entity) {
    //     throw new NotFoundException(`user with username ${username} not found`);
    // }
    // return entity;
  }

  async updateUser(id: any, updateDto, files, solidRequestContext: any = {}) {
    const user = await this.repo.findOne({
      where: { id: id },
      relations: {
        roles: true,
      },
    });
    if (!user) {
      throw new Error(ERROR_MESSAGES.USER_NOT_FOUND);
    }

    const { roles, ...userUpdateDto } = updateDto || {};
    const savedUser = await this.update(
      id,
      userUpdateDto,
      files,
      true,
      solidRequestContext,
    );

    if (roles != null) {
      await this.addRolesToUser(savedUser.username, roles);
      return this.repo.findOne({
        where: { id: savedUser.id },
        relations: { roles: true },
      });
    }

    return savedUser;
  }

  async addRoleToUser(username: string, roleName: string): Promise<User> {
    // Find the role, find the user and populate the many 2 many table.
    const user = await this.repo.findOne({
      where: { username: username },
      relations: {
        roles: true,
      },
    });
    if (!user) {
      throw new Error(ERROR_MESSAGES.USER_NOT_FOUND_BY_USERNAME(username));
    }
    const role = await this.roleRepository.findOne({
      where: { name: roleName },
    });
    if (!role) {
      throw new Error(ERROR_MESSAGES.ROLE_NOT_FOUND(roleName));
    }

    if (user.roles && user.roles.length > 0) {
      user.roles.push(role);
    } else {
      user.roles = [role];
    }

    return await this.repo.save(user);
  }

  async addRolesToUser(username: string, roleNames: string[]): Promise<User> {
    const user = await this.nonSecurityRuleAwareRepo.findOne({
      where: { username: username },
      relations: { roles: true },
    });

    if (!user) {
      throw new Error(ERROR_MESSAGES.USER_NOT_FOUND_BY_USERNAME(username));
    }

    const roles = await this.roleRepository.find({
      where: roleNames.map((roleName) => ({ name: roleName })),
    });

    if (roles.length !== roleNames.length) {
      const foundRoleNames = roles.map((role) => role.name);
      const missingRoles = roleNames.filter(
        (roleName) => !foundRoleNames.includes(roleName),
      );
      throw new Error(ERROR_MESSAGES.ROLES_NOT_FOUND(missingRoles));
    }

    const currentRoles = user.roles.map((role) => role.name);

    const rolesToAdd = roles.filter(
      (role) => !currentRoles.includes(role.name),
    );

    const rolesToRemove = user.roles.filter(
      (role) => !roleNames.includes(role.name),
    );

    if (rolesToAdd.length > 0) {
      user.roles.push(...rolesToAdd);
    }

    if (rolesToRemove.length > 0) {
      user.roles = user.roles.filter((role) => !rolesToRemove.includes(role));
    }

    return await this.nonSecurityRuleAwareRepo.save(user);
  }

  async removeRoleFromUser(username: string, roleName: string): Promise<User> {
    // load the role with the respective permissions.
    const user = await this.repo.findOne({
      where: {
        username: username,
      },
      relations: {
        roles: true,
      },
    });

    if (!user) {
      throw new Error(ERROR_MESSAGES.USER_NOT_FOUND_BY_USERNAME(username));
    }

    // modify the permissions array.
    user.roles = user.roles.filter((role) => role.name !== roleName);

    return await this.repo.save(user);
  }

  // PROVIDER SPECIFIC CODE
  async resolveUserOnOauthGoogle(oauthUserDto: OauthUserDto): Promise<User> {
    const user = await this.repo.findOne({
      where: {
        email: oauthUserDto.email,
      },
      relations: {
        roles: true,
      },
    });

    // if we are unable to find a user then we need to create one.
    if (!user) {
      // Social sign-in provisions an app user, so it is built and roled the same way
      // public signup and OTP registration are: entity through the registered
      // extension-user provider when there is one (see buildSignupTarget), roles
      // through resolveSelfRegistrationRoles below, which asks that same provider
      // first and falls back to `defaultRole`.
      const { entity, repo } = await this.buildSignupTarget(oauthUserDto, true);
      entity.username = oauthUserDto.email;
      entity.email = oauthUserDto.email;
      entity.fullName = oauthUserDto.name;
      entity.lastLoginProvider = oauthUserDto.provider;
      entity.accessCode = oauthUserDto.accessCode;
      entity.googleAccessToken = oauthUserDto.accessToken;
      entity.googleId = oauthUserDto.providerId;
      entity.googleProfilePicture = oauthUserDto.picture;

      const savedUser = await repo.save(entity);

      // Initialize the user roles
      await this.initializeRolesForNewUser(
        this.resolveSelfRegistrationRoles(oauthUserDto),
        savedUser,
      );
    }
    // else we update the user and store the generated code & access token.
    else {
      const entity = await this.repo.preload({
        id: user.id,
        lastLoginProvider: oauthUserDto.provider,
        accessCode: oauthUserDto.accessCode,
        googleAccessToken: oauthUserDto.accessToken,
        googleId: oauthUserDto.providerId,
        googleProfilePicture: oauthUserDto.picture,
      });

      await this.repo.save(entity);
    }

    return user;
  }

  async resolveUserOnOauthFacebook(oauthUserDto: OauthUserDto): Promise<User> {
    const normalizedEmail = oauthUserDto.email?.trim().toLowerCase();
    let user: User | null = null;

    if (oauthUserDto.providerId) {
      user = await this.repo.findOne({
        where: {
          facebookId: oauthUserDto.providerId,
        },
        relations: {
          roles: true,
        },
      });
    }

    if (!user) {
      const facebookProviderFallback = `facebook_${oauthUserDto.providerId}`;
      const facebookNameUsername = this.buildFacebookUsernameBase(
        oauthUserDto.name,
      );
      // let username = normalizedEmail || facebookNameUsername;
      let username = facebookNameUsername;

      let email = normalizedEmail;

      // Avoid clashing with local users that already own the same email/username.
      if (normalizedEmail) {
        const existingByEmail = await this.repo.findOne({
          where: { email: normalizedEmail },
        });
        if (existingByEmail) {
          username = facebookNameUsername;
          email = null;
        }
      }
      username = await this.resolveUniqueUsername(
        username,
        // facebookProviderFallback,
      );

      // See resolveUserOnOauthGoogle for why entity and roles both go through the
      // extension-user provider first, falling back to a plain User / `defaultRole`.
      const { entity, repo } = await this.buildSignupTarget(oauthUserDto, true);
      entity.username = username;
      entity.email = email;
      entity.fullName = oauthUserDto.name;
      entity.lastLoginProvider = oauthUserDto.provider;
      entity.accessCode = oauthUserDto.accessCode;
      entity.facebookAccessToken = oauthUserDto.accessToken;
      entity.facebookId = oauthUserDto.providerId;
      entity.facebookProfilePicture = oauthUserDto.picture;

      const savedUser = await repo.save(entity);

      await this.initializeRolesForNewUser(
        this.resolveSelfRegistrationRoles(oauthUserDto),
        savedUser,
      );
      return savedUser;
    } else {
      const entity = await this.repo.preload({
        id: user.id,
        lastLoginProvider: oauthUserDto.provider,
        accessCode: oauthUserDto.accessCode,
        facebookAccessToken: oauthUserDto.accessToken,
        facebookId: oauthUserDto.providerId,
        facebookProfilePicture: oauthUserDto.picture,
      });
      await this.repo.save(entity);
      return entity;
    }
  }

  async resolveUserOnOauthMicrosoft(oauthUserDto: OauthUserDto): Promise<User> {
    const user = await this.repo.findOne({
      where: {
        email: oauthUserDto.email,
      },
      relations: {
        roles: true,
      },
    });

    if (!user) {
      // See resolveUserOnOauthGoogle for why entity and roles both go through the
      // extension-user provider first, falling back to a plain User / `defaultRole`.
      const { entity, repo } = await this.buildSignupTarget(oauthUserDto, true);
      entity.username = oauthUserDto.email;
      entity.email = oauthUserDto.email;
      entity.fullName = oauthUserDto.name;
      entity.lastLoginProvider = oauthUserDto.provider;
      entity.accessCode = oauthUserDto.accessCode;
      entity.microsoftAccessToken = oauthUserDto.accessToken;
      entity.microsoftId = oauthUserDto.providerId;
      entity.microsoftProfilePicture = oauthUserDto.picture;

      const savedUser = await repo.save(entity);

      await this.initializeRolesForNewUser(
        this.resolveSelfRegistrationRoles(oauthUserDto),
        savedUser,
      );
    } else {
      const entity = await this.repo.preload({
        id: user.id,
        lastLoginProvider: oauthUserDto.provider,
        accessCode: oauthUserDto.accessCode,
        microsoftAccessToken: oauthUserDto.accessToken,
        microsoftId: oauthUserDto.providerId,
        microsoftProfilePicture: oauthUserDto.picture,
      });

      await this.repo.save(entity);
    }
    return user;
  }

  async resolveUserOnOauthMicrosoftActiveDirectory(
    oauthUserDto: OauthUserDto,
  ): Promise<User> {
    const user = await this.repo.findOne({
      where: {
        email: oauthUserDto.email,
      },
      relations: {
        roles: true,
      },
    });

    if (!user) {
      // See resolveUserOnOauthGoogle for why entity and roles both go through the
      // extension-user provider first, falling back to a plain User / `defaultRole`.
      const { entity, repo } = await this.buildSignupTarget(oauthUserDto, true);
      entity.username = oauthUserDto.email;
      entity.email = oauthUserDto.email;
      entity.fullName = oauthUserDto.name;
      entity.lastLoginProvider = oauthUserDto.provider;
      entity.accessCode = oauthUserDto.accessCode;
      entity.microsoftActiveDirectoryAccessToken = oauthUserDto.accessToken;
      entity.microsoftActiveDirectoryId = oauthUserDto.providerId;
      entity.microsoftActiveDirectoryProfilePicture = oauthUserDto.picture;

      const savedUser = await repo.save(entity);

      await this.initializeRolesForNewUser(
        this.resolveSelfRegistrationRoles(oauthUserDto),
        savedUser,
      );
    } else {
      const entity = await this.repo.preload({
        id: user.id,
        lastLoginProvider: oauthUserDto.provider,
        accessCode: oauthUserDto.accessCode,
        microsoftActiveDirectoryAccessToken: oauthUserDto.accessToken,
        microsoftActiveDirectoryId: oauthUserDto.providerId,
        microsoftActiveDirectoryProfilePicture: oauthUserDto.picture,
      });

      await this.repo.save(entity);
    }
    return user;
  }

  async findUsersByRole(
    roleName: string,
    relations: any = {},
  ): Promise<User[]> {
    return await this.repo.find({
      where: {
        roles: {
          name: roleName,
        },
      },
      relations: relations,
    });
  }

  async checkIfPermissionExists(query: any, activeUser: ActiveUserData) {
    const external = (p: string) => typeof p === 'string' && (p.startsWith('external-connection:') ||
      /^ExternalConnection(?:Provider|Execution|Activity)?Controller\./.test(p));
    const requested = query.permissionNames;
    if (Array.isArray(requested) && requested.some(external)) {
      const fresh = await currentExternalActor(this.entityManager, activeUser.sub);
      return [...new Set([...activeUser.permissions.filter(p => !external(p)), ...fresh.permissions.filter(external)])]
        .filter(p => requested.includes(p));
    }
    return activeUser.permissions.filter(p => requested.includes(p));
  }

  async initializeRolesForNewUser(roles: string[], user: User) {
    if (!user.id) {
      throw new BadRequestException(ERROR_MESSAGES.USER_MISSING_ID);
    }
    let userRoles = [];
    // Default Internal user role assigned
    userRoles.push("Internal User");
    if (roles) {
      userRoles = [...userRoles, ...roles];
    }
    userRoles = Array.from(new Set([...userRoles]));
    if (userRoles.length > 0) {
      await this.addRolesToUser(user.username, userRoles);
    }
  }

  async hashPassword(password: string): Promise<{
    password: string;
    passwordScheme: string;
    passwordSchemeVersion: number;
  }> {
    const hashedPassword = await this.hashingService.hash(password);

    return {
      password: hashedPassword,
      passwordScheme: this.hashingService.name(),
      passwordSchemeVersion: this.hashingService.currentVersion(),
    };
  }
}
