import 'reflect-metadata';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AUTH_TYPE_KEY } from '../decorators/auth.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { SKIP_PERMISSIONS_KEY } from '../decorators/skip-permissions.decorator';
import { AuthType } from '../enums/auth-type.enum';
import { AuthenticationController } from '../controllers/authentication.controller';
import { REQUEST_USER_KEY } from '../constants';
import { ApiKeyGuard } from './api-key.guard';
import { AuthenticationGuard } from './authentication.guard';
import { PermissionsGuard } from './permissions.guard';

describe('API key exchange permissions', () => {
    const reflector = new Reflector();
    const guard = new PermissionsGuard(reflector);
    const handler = AuthenticationController.prototype.apiKeyMe;

    function context(request: object, method: Function = handler): ExecutionContext {
        return {
            getHandler: () => method,
            getClass: () => AuthenticationController,
            switchToHttp: () => ({ getRequest: () => request }),
        } as unknown as ExecutionContext;
    }

    it('requires API key authentication but not a role permission', () => {
        expect(reflector.get(IS_PUBLIC_KEY, handler)).not.toBe(true);
        expect(reflector.get(AUTH_TYPE_KEY, handler)).toEqual([AuthType.ApiKey]);
        expect(reflector.get(SKIP_PERMISSIONS_KEY, handler)).toBe(true);
        expect(guard.canActivate(context({}))).toBe(true);
    });

    it('still checks permissions on other IAM endpoints', () => {
        const method = AuthenticationController.prototype.me;
        expect(guard.canActivate(context({ isListedInPublicRole: false }, method))).toBe(false);
    });

    it('lets a valid Internal User key through both guards and rejects an invalid key', async () => {
        const user = { sub: 3, username: 'sa2', roles: ['Internal User'], permissions: [] };
        const validate = jest.fn(async (key: string) => {
            if (key !== 'valid-key') throw new UnauthorizedException();
            return user;
        });
        const cls = { set: jest.fn() };
        const apiKeyGuard = new ApiKeyGuard({ validate } as any, cls as any);
        const authenticationGuard = new AuthenticationGuard(
            reflector, { canActivate: jest.fn() } as any, apiKeyGuard,
            { canActivate: jest.fn() } as any,
            { permissionExistsInRole: jest.fn().mockResolvedValue([]) } as any,
            cls as any,
        );

        const validRequest = { headers: { 'solidx-api-key': 'valid-key' } };
        expect(await authenticationGuard.canActivate(context(validRequest))).toBe(true);
        expect(validRequest[REQUEST_USER_KEY]).toBe(user);
        expect(guard.canActivate(context(validRequest))).toBe(true);

        const invalidRequest = { headers: { 'solidx-api-key': 'bad-key' } };
        await expect(authenticationGuard.canActivate(context(invalidRequest))).rejects.toBeInstanceOf(UnauthorizedException);
        expect(validate).toHaveBeenCalledWith('bad-key');
    });
});
