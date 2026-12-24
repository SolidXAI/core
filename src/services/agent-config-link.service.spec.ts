import { AgentToolService } from './agent-tool.service';
import { CRUDService } from './crud.service';

describe('AgentConfigLinkService large texts', () => {
    const service: AgentToolService = Object.create(AgentToolService.prototype);
    const link = () => ({
        id: 1, requiresApproval: true,
        agentRegistry: { id: 44, title: 'Jira', systemPrompt: 'You are' },
        agentToolRegistry: { id: 9, name: 'jira_search', sourceCode: 'print(1)' },
        agentSkillRegistry: { id: 3, name: 'triage', body: '# Triage' },
    });
    const summary = {
        id: 1, requiresApproval: true,
        agentRegistry: { id: 44, title: 'Jira' }, agentToolRegistry: { id: 9, name: 'jira_search' }, agentSkillRegistry: { id: 3, name: 'triage' },
    };
    afterEach(() => jest.restoreAllMocks());

    it('are left out of a list of links, and links without loaded records stay as they are', async () => {
        jest.spyOn(CRUDService.prototype, 'find').mockResolvedValue({ meta: { totalRecords: 2 }, records: [link(), { id: 2, agentRegistry: null }] });
        expect(await service.find({ limit: 10 })).toEqual({ meta: { totalRecords: 2 }, records: [summary, { id: 2, agentRegistry: null }] });
    });

    it('leaves a grouped result alone', async () => {
        jest.spyOn(CRUDService.prototype, 'find').mockResolvedValue({ groupMeta: [{ groupValue: '1' }] });
        expect(await service.find({ groupBy: ['id'] })).toEqual({ groupMeta: [{ groupValue: '1' }] });
    });

    it('are left out of a single link', async () => {
        jest.spyOn(CRUDService.prototype, 'findOne').mockResolvedValue(link() as any);
        expect(await service.findOne(1)).toEqual(summary);
    });
});
