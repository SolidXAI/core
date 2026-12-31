import 'reflect-metadata';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'crypto';
import { User } from '../entities/user.entity';
import { AccessTokenGuard } from '../guards/access-token.guard';
import { ApiKeyGuard } from '../guards/api-key.guard';
import { ApiKeyService } from './api-key.service';
import { AuthenticationService } from './authentication.service';

const past = () => new Date(Date.now() - 60_000);
const future = () => new Date(Date.now() + 60_000);

/** One user and one API key, held in memory and queried the way the services do. */
function setup() {
    const jwt = new JwtService();
    const config: Record<string, unknown> = { audience: 'login-test', issuer: 'login-test', secret: 'login-test-secret', accessTokenTtl: 300, refreshTokenTtl: 600 };
    const settings: any = { getConfigValue: (name: string) => config[name] };
    const user: any = { id: 5, active: true, forcePasswordChange: false, username: 'agent', roles: [{ name: 'Reviewer' }] };
    const key: any = { id: 17, isActive: true, expiresAt: null, user, hashedKey: createHash('sha256').update('raw-key').digest('hex') };
    const users = { existsBy: jest.fn(async (w: any) => w.id === user.id && w.active === user.active) };
    const findKey = async ({ where: w }: any) => (w.id ?? key.id) === key.id && (w.hashedKey ?? key.hashedKey) === key.hashedKey
        && w.isActive === key.isActive && (w.user?.id ?? user.id) === user.id ? key : null;
    const manager: any = { getRepository: (type: any) => type === User ? users : { findOne: findKey } };
    const keys: any = { manager, findOne: findKey, update: jest.fn(async () => undefined) };
    const permissions: any = { findAllUsingRoles: async () => [{ name: 'SomeController.read' }] };
    const rotate = jest.fn(async () => ({ deviceKey: 'browser', refreshToken: 'rotated' }));
    const auth: AuthenticationService = Object.assign(Object.create(AuthenticationService.prototype), {
        jwtService: jwt, settingService: settings, userRepository: { manager, findOne: async () => user },
        activeSessionStorage: { clearActiveSession: async () => undefined },
        refreshTokenIdsStorage: { areConcurrentLoginsAllowed: () => true, validateAndRotate: rotate },
        userActivityHistoryService: { logEvent: async () => undefined },
        generateRefreshToken: async (u: any, _id: any, deviceKey: string) => jwt.signAsync({ sub: u.id, deviceKey }, { audience: 'login-test', issuer: 'login-test', secret: 'login-test-secret', expiresIn: 600 }),
    });
    const service = new ApiKeyService(keys, permissions, auth, undefined);
    const cls: any = { set: jest.fn() };
    const context = (headers: any) => ({ switchToHttp: () => ({ getRequest: () => ({ headers }) }) }) as unknown as ExecutionContext;
    const bearer = new AccessTokenGuard(jwt, permissions, { getActiveSession: jest.fn() } as any, { isEnabled: () => false } as any, settings, cls, service);
    const keyGuard = new ApiKeyGuard(service, cls);
    return {
        user, key, users, service, auth, rotate,
        asBearer: (token: string) => bearer.canActivate(context({ authorization: `Bearer ${token}` })),
        asKey: () => keyGuard.canActivate(context({ 'solidx-api-key': 'raw-key' })),
        login: async () => (await auth.generateTokens(user, 'browser')),
    };
}
type Harness = ReturnType<typeof setup>;
const unusable: [string, (h: Harness) => void][] = [
    ['revoked key', h => { h.key.isActive = false; }],
    ['expired key', h => { h.key.expiresAt = past(); }],
    ['deactivated user', h => { h.user.active = false; }],
];

describe('API keys and logins of inactive users', () => {
    it('accepts an active key and login, including a key that has not expired yet', async () => {
        const h = setup(); h.key.expiresAt = future();
        await expect(h.asKey()).resolves.toBe(true);
        const exchanged = await h.service.apiKeyMe('raw-key');
        expect(exchanged.user).toMatchObject({ id: 5, roles: ['Reviewer'] });
        await expect(h.asBearer(exchanged.accessToken)).resolves.toBe(true);
        await expect(h.asBearer((await h.login()).accessToken)).resolves.toBe(true);
    });
    it.each(unusable)('refuses authentication and exchange with a %s', async (_name, change) => {
        const h = setup(); change(h);
        await expect(h.asKey()).rejects.toBeInstanceOf(UnauthorizedException);
        await expect(h.service.apiKeyMe('raw-key')).rejects.toBeInstanceOf(UnauthorizedException);
    });
    it.each([undefined, '', ['raw-key'], 'other-key'])('refuses exchange with key %p', async value => {
        await expect(setup().service.apiKeyMe(value as any)).rejects.toBeInstanceOf(UnauthorizedException);
    });
    it.each(unusable)('ends a login already created from the key: %s', async (_name, change) => {
        const h = setup(); const tokens = await h.service.apiKeyMe('raw-key'); change(h);
        await expect(h.asBearer(tokens.accessToken)).rejects.toBeInstanceOf(UnauthorizedException);
        await expect(h.auth.refreshTokens({ refreshToken: tokens.refreshToken } as any)).rejects.toBeInstanceOf(UnauthorizedException);
        expect(h.rotate).not.toHaveBeenCalled();
    });
    it('ends an ordinary login when the user is deactivated, and restores it on reactivation', async () => {
        const h = setup(); const tokens = await h.login();
        h.user.active = false;
        await expect(h.asBearer(tokens.accessToken)).rejects.toBeInstanceOf(UnauthorizedException);
        await expect(h.auth.refreshTokens({ refreshToken: tokens.refreshToken } as any)).rejects.toBeInstanceOf(UnauthorizedException);
        h.user.active = true;
        await expect(h.asBearer(tokens.accessToken)).resolves.toBe(true);
        await expect(h.auth.refreshTokens({ refreshToken: tokens.refreshToken } as any)).resolves.toMatchObject({ refreshToken: 'rotated' });
    });
    it('leaves ordinary logins alone when an unrelated key is revoked', async () => {
        const h = setup(); const tokens = await h.login(); h.key.isActive = false;
        await expect(h.asBearer(tokens.accessToken)).resolves.toBe(true);
    });
});
