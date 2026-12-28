import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { REQUEST_USER_KEY } from '../constants';
import { ExternalConnectionAccessGuard } from './external-connection-access.guard';
import { PermissionsGuard } from './permissions.guard';
import { ExternalConnectionController } from '../controllers/external-connection.controller';
import { ExternalConnectionProviderController } from '../controllers/external-connection-provider.controller';
import { ExternalConnectionExecutionController } from '../controllers/external-connection-execution.controller';
import { ExternalConnectionActivityController } from '../controllers/external-connection-activity.controller';

const permission = 'ExternalConnectionExecutionController.execute';
function setup() {
    const reflector = new Reflector();
    const user = { id: 1, active: true, roles: [{ name: 'Accounts', permissions: [{ name: permission }] }] };
    const db = { manager: { findOne: jest.fn(async () => user) } };
    const cls = { set: jest.fn() };
    const original = { sub: 1, permissions: [permission], roles: ['OldRole'], apiKeyId: 5 };
    const request: any = { [REQUEST_USER_KEY]: original };
    const context: any = {
        getClass: () => ExternalConnectionExecutionController,
        getHandler: () => ExternalConnectionExecutionController.prototype.execute,
        switchToHttp: () => ({ getRequest: () => request }),
    };
    return { user, db, cls, request, context, guard: new ExternalConnectionAccessGuard(db as any, reflector, cls as any), global: new PermissionsGuard(reflector) };
}

describe('ExternalConnectionAccessGuard', () => {
    it.each([ExternalConnectionController, ExternalConnectionProviderController, ExternalConnectionExecutionController, ExternalConnectionActivityController])('is registered locally on %p', controller => {
        expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toContain(ExternalConnectionAccessGuard);
    });
    it('refreshes the authenticated request and CLS after the ordinary global permission check', async () => {
        const h = setup();
        expect(h.global.canActivate(h.context)).toBe(true);
        await expect(h.guard.canActivate(h.context)).resolves.toBe(true);
        expect(h.request[REQUEST_USER_KEY]).toMatchObject({ sub: 1, roles: ['Accounts'], permissions: [permission], apiKeyId: 5 });
        expect(h.cls.set).toHaveBeenCalledWith(REQUEST_USER_KEY, h.request[REQUEST_USER_KEY]);
    });
    it('denies a revoked controller permission even when the global check passes', async () => {
        const h = setup();
        h.user.roles = [];
        expect(h.global.canActivate(h.context)).toBe(true);
        await expect(h.guard.canActivate(h.context)).resolves.toBe(false);
        expect(h.cls.set).not.toHaveBeenCalled();
    });
    it('requires identity even if the ordinary global guard allows the Public role', async () => {
        const h = setup();
        delete h.request[REQUEST_USER_KEY];
        h.request.isListedInPublicRole = true;
        expect(h.global.canActivate(h.context)).toBe(true);
        await expect(h.guard.canActivate(h.context)).rejects.toThrow('Unauthorized');
    });
    it('does not require a logged-in actor for the explicitly public OAuth callback', async () => {
        const h = setup();
        delete h.request[REQUEST_USER_KEY];
        h.context.getClass = () => ExternalConnectionController;
        h.context.getHandler = () => ExternalConnectionController.prototype.callback;
        expect(h.global.canActivate(h.context)).toBe(true);
        await expect(h.guard.canActivate(h.context)).resolves.toBe(true);
        expect(h.db.manager.findOne).not.toHaveBeenCalled();
    });
});
