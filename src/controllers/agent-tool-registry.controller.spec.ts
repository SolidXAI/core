import { AgentToolRegistryController } from './agent-tool-registry.controller';

jest.mock('../services/agent-tool-registry.service', () => ({ AgentToolRegistryService: class {} }));

describe('AgentToolRegistryController create', () => {
  const create = jest.fn(async (dto: any) => dto);
  const controller = new AgentToolRegistryController({ create } as any);

  it('remembers the chat session a tool was created from', async () => {
    await expect(controller.create({ name: 'probe' } as any, [], ' session-1 ')).resolves.toEqual({ name: 'probe', proposalSessionId: 'session-1' });
  });

  it('leaves the session empty for a tool created outside a chat', async () => {
    await expect(controller.create({ name: 'probe' } as any, [])).resolves.toEqual({ name: 'probe' });
  });
});
