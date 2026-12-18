import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { AgentProviderController } from './agent-provider.controller';

describe('AgentProviderController', () => {
  const manager = {
    listProviders: jest.fn().mockResolvedValue({ providers: [] }),
    getProvider: jest.fn().mockResolvedValue({ id: 'claude' }),
    getProviderModels: jest.fn().mockResolvedValue({ models: [] }),
    getProviderSettings: jest.fn().mockResolvedValue({ enabled: true }),
    saveProviderSettings: jest.fn().mockResolvedValue({ enabled: false }),
    getProviderInstall: jest.fn().mockResolvedValue({ phase: 'idle' }),
    startProviderInstall: jest.fn().mockResolvedValue({ phase: 'verifying' }),
    cancelProviderInstall: jest.fn().mockResolvedValue({ phase: 'cancelled' }),
  };
  const controller = new AgentProviderController(manager as any);

  beforeEach(() => jest.clearAllMocks());

  it('forwards forceRefresh unchanged and lets the manager decide admin checks', async () => {
    await controller.listProviders('Bearer t', 'true');
    await controller.listProviders('Bearer t', 'false');
    await controller.getProvider('Bearer t', 'claude', 'true');
    await controller.saveProviderSettings('Bearer t', 'claude', { enabled: false });
    await controller.startProviderInstall('Bearer t', 'claude');
    await controller.cancelProviderInstall('Bearer t', 'claude');

    expect(manager.listProviders.mock.calls).toEqual([
      [{ Authorization: 'Bearer t' }, true],
      [{ Authorization: 'Bearer t' }, false],
    ]);
    expect(manager.getProvider).toHaveBeenCalledWith({ Authorization: 'Bearer t' }, 'claude', true);
    expect(manager.saveProviderSettings).toHaveBeenCalledWith({ Authorization: 'Bearer t' }, 'claude', { enabled: false });
    expect(manager.startProviderInstall).toHaveBeenCalledWith({ Authorization: 'Bearer t' }, 'claude');
    expect(manager.cancelProviderInstall).toHaveBeenCalledWith({ Authorization: 'Bearer t' }, 'claude');
  });

  it('accepts solidx-api-key when Bearer is absent, prefers Bearer, and returns 401 when neither exists', async () => {
    await controller.listProviders(undefined, 'true', 'api-key-123');
    await controller.listProviders('Bearer jwt-1', 'false', 'api-key-123');

    expect(manager.listProviders.mock.calls).toEqual([
      [{ 'solidx-api-key': 'api-key-123' }, true],
      [{ Authorization: 'Bearer jwt-1' }, false],
    ]);
    expect(() => controller.listProviders(undefined, 'false', undefined)).toThrow(UnauthorizedException);
    expect(() => controller.listProviders('Basic abc', 'false', '')).toThrow(UnauthorizedException);
  });

  it('rejects invalid providerId values across all routes with 400 Unknown provider', async () => {
    const badIds = ['..', 'a/b', '', 'a'.repeat(33), 'Claude'];
    for (const bad of badIds) {
      for (const invoke of [
        () => controller.getProvider('Bearer t', bad, 'false'),
        () => controller.getProviderModels('Bearer t', bad),
        () => controller.getProviderSettings('Bearer t', bad),
        () => controller.saveProviderSettings('Bearer t', bad, { enabled: false }),
        () => controller.getProviderCredentials('Bearer t', bad),
        () => controller.saveProviderCredentials('Bearer t', bad, { method: 'account' }),
        () => controller.getProviderInstall('Bearer t', bad),
        () => controller.startProviderInstall('Bearer t', bad),
        () => controller.cancelProviderInstall('Bearer t', bad),
      ]) {
        expect(invoke).toThrow(BadRequestException);
        expect(invoke).toThrow('Unknown provider');
      }
    }
    expect(manager.getProvider).not.toHaveBeenCalled();
    expect(manager.saveProviderSettings).not.toHaveBeenCalled();

    for (const good of ['claude', 'pi', 'open-code_1']) {
      await controller.getProvider('Bearer t', good, 'false');
    }
    expect(manager.getProvider.mock.calls.map((c) => c[1])).toEqual(['claude', 'pi', 'open-code_1']);
  });
});
