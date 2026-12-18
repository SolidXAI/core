import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { AgentProviderController } from './agent-provider.controller';

/** The Providers page's API keys: passed on to AgentHub (which checks admin), validated at the boundary, never stored here. */
describe('AgentProviderController credentials', () => {
  const setup = () => {
    const manager = {
      getProviderCredentials: jest.fn().mockResolvedValue({ method: 'account' }),
      saveProviderCredentials: jest.fn().mockResolvedValue({ method: 'api_key' }),
    };
    return { manager, controller: new AgentProviderController(manager as any) };
  };

  it('forwards Bearer or solidx-api-key credentials when reading and saving sign-in settings', async () => {
    const { manager, controller } = setup();
    await controller.getProviderCredentials('Bearer t', 'claude');
    await controller.getProviderCredentials(undefined, 'claude', 'api-key-1');
    await controller.saveProviderCredentials('Bearer t', 'opencode',
      { method: 'api_key', keys: { OPENROUTER_API_KEY: 'sk-or-1', GROQ_API_KEY: null }, extra: 1 } as any);
    await controller.saveProviderCredentials(undefined, 'claude', { method: 'account' }, 'api-key-2');

    expect(manager.getProviderCredentials.mock.calls).toEqual([
      [{ Authorization: 'Bearer t' }, 'claude'],
      [{ 'solidx-api-key': 'api-key-1' }, 'claude'],
    ]);
    expect(manager.saveProviderCredentials.mock.calls).toEqual([
      [{ Authorization: 'Bearer t' }, 'opencode', { method: 'api_key', keys: { OPENROUTER_API_KEY: 'sk-or-1', GROQ_API_KEY: null } }],
      [{ 'solidx-api-key': 'api-key-2' }, 'claude', { method: 'account' }],
    ]);
  });

  it('requires Bearer or solidx-api-key authentication', () => {
    const { manager, controller } = setup();
    expect(() => controller.getProviderCredentials(undefined, 'claude')).toThrow(UnauthorizedException);
    expect(() => controller.saveProviderCredentials(undefined, 'claude', { method: 'api_key' })).toThrow(UnauthorizedException);
    expect(manager.getProviderCredentials).not.toHaveBeenCalled();
    expect(manager.saveProviderCredentials).not.toHaveBeenCalled();
  });

  it('refuses an invalid providerId or a malformed change', () => {
    const { manager, controller } = setup();
    expect(() => controller.getProviderCredentials('Bearer t', '../etc')).toThrow(BadRequestException);
    expect(() => controller.saveProviderCredentials('Bearer t', 'Claude', { method: 'api_key' })).toThrow(BadRequestException);
    expect(() => controller.saveProviderCredentials('Bearer t', 'claude', { method: 'token' })).toThrow(BadRequestException);
    expect(() => controller.saveProviderCredentials('Bearer t', 'claude', { keys: ['x'] })).toThrow(BadRequestException);
    expect(() => controller.saveProviderCredentials('Bearer t', 'claude', { keys: { A: 1 } })).toThrow(BadRequestException);
    expect(manager.getProviderCredentials).not.toHaveBeenCalled();
    expect(manager.saveProviderCredentials).not.toHaveBeenCalled();
  });
});
