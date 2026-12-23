import { AgentToolGroupController } from './agent-tool-group.controller';

jest.mock('../services/agent-tool-group.service', () => ({ AgentToolGroupService: class {} }));

describe('AgentToolGroupController create', () => {
  const create = jest.fn(async (dto: any) => dto);
  const controller = new AgentToolGroupController({ create } as any);

  it('remembers the chat session a group was created from', async () => {
    await expect(controller.create({ name: 'probe' } as any, [], ' session-1 ')).resolves.toEqual({ name: 'probe', proposalSessionId: 'session-1' });
  });

  it('leaves the session empty for a group created outside a chat', async () => {
    await expect(controller.create({ name: 'probe' } as any, [])).resolves.toEqual({ name: 'probe' });
  });
});
