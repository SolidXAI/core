import { AgentSkillRegistryController } from './agent-skill-registry.controller';

jest.mock('../services/agent-skill-registry.service', () => ({ AgentSkillRegistryService: class {} }));

describe('AgentSkillRegistryController create', () => {
  const create = jest.fn(async (dto: any) => dto);
  const controller = new AgentSkillRegistryController({ create } as any);

  it('remembers the chat session a skill was created from', async () => {
    await expect(controller.create({ name: 'probe' } as any, [], ' session-1 ')).resolves.toEqual({ name: 'probe', proposalSessionId: 'session-1' });
  });

  it('leaves the session empty for a skill created outside a chat', async () => {
    await expect(controller.create({ name: 'probe' } as any, [])).resolves.toEqual({ name: 'probe' });
  });
});
