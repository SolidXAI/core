import { AgentProviderController } from './agent-provider.controller';

describe('AgentProviderController', () => {
  const manager = {
    listProviders: jest.fn().mockResolvedValue({ providers: [] }),
    getProvider: jest.fn().mockResolvedValue({ id: 'claude' }),
  };
  const controller = new AgentProviderController(manager as any);
  const admin = { roles: ['Admin'] } as any;
  const internal = { roles: ['Internal User'] } as any;

  beforeEach(() => jest.clearAllMocks());

  it('forces a fresh check of every CLI for admins only', async () => {
    await controller.listProviders('Bearer t', 'true', internal);
    await controller.listProviders('Bearer t', 'true', admin);
    await controller.listProviders('Bearer t', 'false', admin);
    expect(manager.listProviders.mock.calls.map((call) => call[1])).toEqual([false, true, false]);
  });

  it('forces one provider check for admins only', async () => {
    await controller.getProvider('Bearer t', 'claude', 'true', internal);
    await controller.getProvider('Bearer t', 'claude', 'true', admin);
    expect(manager.getProvider.mock.calls.map((call) => call[2])).toEqual([false, true]);
  });
});
