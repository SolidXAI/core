import { Body, Controller, ForbiddenException, Get, Header, HttpCode, HttpStatus, Logger, Param, ParseIntPipe, Patch, Post, Res, Headers } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { ActiveUser } from "../decorators/active-user.decorator";
import { Public } from '../decorators/public.decorator';
import { ChangePasswordDto } from "../dtos/change-password.dto";
import { ConfirmForgotPasswordDto } from '../dtos/confirm-forgot-password.dto';
import { CreateApiKeyDto } from '../dtos/create-api-key.dto';
import { UpdateApiKeyDto } from '../dtos/update-api-key.dto';
import { InitiateForgotPasswordDto } from '../dtos/initiate-forgot-password.dto';
import { RefreshTokenDto } from '../dtos/refresh-token.dto';
import { SsoExchangeDto } from '../dtos/sso-exchange.dto';
import { SignInDto } from '../dtos/sign-in.dto';
import { RegisterPrivateDto } from '../dtos/register-private.dto';
import { SignUpDto } from '../dtos/sign-up.dto';
import { SignupIntent } from '../enums/signup-intent.enum';
import { ActiveUserData } from "../interfaces/active-user-data.interface";
import { ApiKeyService } from '../services/api-key.service';
import { AuthenticationService } from '../services/authentication.service';


// @Auth(AuthType.None)
@Controller('iam')
@ApiTags("Solid Core")
// @UseGuards(ThrottlerGuard)
// @SkipThrottle({login: true, short: true, burst: true, sustained: true}) // disable all sets by default for this controller
export class AuthenticationController {
    private readonly logger = new Logger(AuthenticationController.name);

    constructor(
        private readonly authService: AuthenticationService,
        private readonly apiKeyService: ApiKeyService,
    ) { }

    private requireInteractiveSession(user: ActiveUserData) {
        if (user?.portalApiKeyId) {
            throw new ForbiddenException('This operation requires an interactive session');
        }
    }

    @Public()
    // @SkipThrottle({ login: false, short: true, burst: true, sustained: true }) //Enable the login throttle only
    @Post('register')
    signUp(@Body() signUpDto: SignUpDto) {
        return this.authService.signUp(signUpDto, null, SignupIntent.SelfRegistration);
    }

    @ApiBearerAuth("jwt")
    @Post('register-private')
    signUpPrivate(@Body() signUpDto: RegisterPrivateDto, @ActiveUser() activeUser: ActiveUserData) {
        // The admin console's user form posts here, and carries no extension-model
        // fields - so this creates a plain core user, with the roles the admin chose.
        return this.authService.signUp(signUpDto, activeUser, SignupIntent.CoreUser);
    }

    @Public()
    // @SkipThrottle({ login: false, short: true, burst: true, sustained: true }) //Enable the login throttle only
    @HttpCode(HttpStatus.OK) // by default @Post does 201, we wanted 200 - hence using @HttpCode(HttpStatus.OK)
    @Post('authenticate')
    async signIn(
        @Res({ passthrough: true }) response: Response,
        @Body() signInDto: SignInDto
    ) {
        // This means that we are passing the token back in plain text. 
        // This is less secure. 
        // console.log("signInDto in Signin Controller", signInDto);

        return this.authService.signIn(signInDto);

        // This means we are setting the token as a http only cookie.
        // const accessToken = await this.authService.signIn(signInDto);
        // response.cookie('accessToken', accessToken, {
        //     secure: true,
        //     httpOnly: true,
        //     sameSite: true,
        //   });
    }

    @Public()
    // @SkipThrottle({ login: false, short: true, burst: true, sustained: true }) //Enable the login throttle only
    @HttpCode(HttpStatus.OK) // changed since the default is 201
    @Post('refresh-tokens')
    refreshTokens(@Body() refreshTokenDto: RefreshTokenDto) {
        return this.authService.refreshTokens(refreshTokenDto);
    }

    @Public()
    // @SkipThrottle({ login: false, short: true, burst: true, sustained: true }) //Enable the login throttle only
    @Post('initiate/forgot-password')
    initiateForgotPassword(@Body() initiateForgotPasswordDto: InitiateForgotPasswordDto) {
        return this.authService.initiateForgotPassword(initiateForgotPasswordDto);
    }

    @Public()
    // @SkipThrottle({ login: false, short: true, burst: true, sustained: true }) //Enable the login throttle only
    @Post('confirm/forgot-password')
    confirmForgotPassword(@Body() confirmForgotPasswordDto: ConfirmForgotPasswordDto) {
        return this.authService.confirmForgotPassword(confirmForgotPasswordDto);
    }

    @ApiBearerAuth("jwt")
    @Post('change-password')
    changePassword(@Body() changePasswordDto: ChangePasswordDto, @ActiveUser() activeUser: ActiveUserData) {
        this.requireInteractiveSession(activeUser);
        return this.authService.changePassword(changePasswordDto, activeUser);
    }

    @ApiBearerAuth("jwt")
    @Get('me')
    me(
        @ActiveUser() activeUser: ActiveUserData
    ) {
        return this.authService.me(activeUser);
    }

    @ApiBearerAuth("jwt")
    @Post('logout')
    @Public()
    @HttpCode(HttpStatus.OK)
    async logout(
        @Body('refreshToken') refreshToken: string,
        @Body('allDevices') allDevices?: boolean,
    ) {
        return this.authService.logout(refreshToken, allDevices === true);
    }

    @ApiBearerAuth("jwt")
    @Post('api-keys')
    @HttpCode(HttpStatus.CREATED)
    generateApiKey(
        @Body() dto: CreateApiKeyDto,
        @ActiveUser() activeUser: ActiveUserData,
    ) {
        this.requireInteractiveSession(activeUser);
        return this.apiKeyService.generate(activeUser.sub, dto);
    }

    /**
     * Short-lived key for AgentHub chat sign-in. Only from a signed-in browser
     * session: a request made with an API key or an embed token is refused, so
     * a chat key can never be used to mint the next one.
     */
    @ApiBearerAuth("jwt")
    @Post('api-keys/agent-chat')
    @HttpCode(HttpStatus.CREATED)
    @Header('Cache-Control', 'no-store')
    generateAgentChatKey(@ActiveUser() activeUser: ActiveUserData) {
        this.requireInteractiveSession(activeUser);
        if (activeUser?.apiKeyId) {
            throw new ForbiddenException('Sign in to SolidX to start an AgentHub chat');
        }
        return this.apiKeyService.generateAgentChatKey(activeUser.sub);
    }

    @ApiBearerAuth("jwt")
    @Post('api-keys/users/:userId')
    @HttpCode(HttpStatus.CREATED)
    generateApiKeyForUser(
        @Param('userId', ParseIntPipe) userId: number,
        @Body() dto: CreateApiKeyDto,
        @ActiveUser() activeUser: ActiveUserData,
    ) {
        this.requireInteractiveSession(activeUser);
        return this.apiKeyService.generate(userId, dto);
    }

    @ApiBearerAuth("jwt")
    @Patch('api-keys/:id')
    @HttpCode(HttpStatus.OK)
    updateApiKey(
        @Param('id', ParseIntPipe) id: number,
        @Body() dto: UpdateApiKeyDto,
        @ActiveUser() activeUser: ActiveUserData,
    ) {
        return this.apiKeyService.updateKey(id, activeUser.sub, dto);
    }

    // @Public()
    @ApiHeader({ name: 'solidx-api-key', required: true, description: 'API key for authenticating the request' })
    @Get('api-keys/me')
    async apiKeyMe(@Headers('solidx-api-key') apiKey: string) {
        return this.apiKeyService.apiKeyMe(apiKey);
    }

    @Public()
    @ApiHeader({ name: 'solidx-api-key', required: true, description: 'API key held by the embedding application server' })
    @Header('Cache-Control', 'no-store')
    @HttpCode(HttpStatus.OK)
    @Post('api-keys/portal-session')
    createPortalSession(@Headers('solidx-api-key') apiKey: string) {
        return this.apiKeyService.createPortalSession(apiKey);
    }

    @Post('sso/code')
    @HttpCode(HttpStatus.OK)
    generateSsoCode(
        @ActiveUser() activeUser: ActiveUserData,   
        @Headers('authorization') authorization: string,
    ) {
        const rawAccessToken = authorization?.replace(/^Bearer\s+/i, '');
        return this.authService.generateSsoCode(activeUser, rawAccessToken);
    }

    @Public()
    @Post('sso/exchange')
    @HttpCode(HttpStatus.OK)
    exchangeSsoCode(@Body() ssoExchangeDto: SsoExchangeDto) {
        return this.authService.exchangeSsoCode(ssoExchangeDto.code);
    }
}
