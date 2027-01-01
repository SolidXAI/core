import { AgentRegistry } from '../entities/agent-registry.entity';
import { AgentHubTag } from '../entities/agent-hub-tag.entity';
import { AgentSkill } from '../entities/agent-skill.entity';
import { AgentSkillRegistry } from '../entities/agent-skill-registry.entity';
import { AgentTool } from '../entities/agent-tool.entity';
import { AgentRole } from '../entities/agent-role.entity';
import { AgentToolRegistry } from '../entities/agent-tool-registry.entity';
import { AgentToolCategory } from '../entities/agent-tool-category.entity';
import { AgentToolGroup } from '../entities/agent-tool-group.entity';
import { ModuleMetadataSeederService } from './module-metadata-seeder.service';

describe('AgentHub metadata seeding', () => {
    it('seeds tags, skills, tools, tool groups, then agents', async () => {
        const seeder = Object.create(ModuleMetadataSeederService.prototype) as any;
        const order: string[] = [];
        seeder.getSeedArray = (records: any[]) => records;
        seeder.getModuleByUserKeyCached = async () => ({ id: 1, name: 'example' });
        seeder.seedAgentHubTags = async () => { order.push('tags'); return 1; };
        seeder.seedAgentHubSkills = async () => { order.push('skills'); return 1; };
        seeder.seedAgentHubTools = async () => { order.push('tools'); return 1; };
        seeder.seedAgentHubToolGroups = async () => { order.push('toolGroups'); return 1; };
        seeder.seedAgentHubAgents = async () => { order.push('agents'); return 1; };

        await seeder.seedAgentHubRegistries({
            moduleMetadata: { name: 'example' },
            agenthubTags: [{}], agenthubSkills: [{}], agenthubTools: [{}], agenthubToolGroups: [{}], agenthubAgents: [{}],
        });

        expect(order).toEqual(['tags', 'skills', 'tools', 'toolGroups', 'agents']);
    });

    it('creates tags with their module and links existing tags without replacing their data', async () => {
        const seeder = Object.create(ModuleMetadataSeederService.prototype) as any;
        const module = { id: 1, name: 'example' };
        const rows = new Map<string, any>([['existing', { id: 2, name: 'existing', module: null }]]);
        const repo = {
            findOne: async ({ where }: any) => rows.get(where.name),
            update: async (id: number, changes: any) => {
                const row = [...rows.values()].find((item) => item.id === id);
                Object.assign(row, changes);
            },
            create: (value: any) => value,
            save: async (value: any) => { rows.set(value.name, value); return value; },
        };
        seeder.dataSource = { getRepository: (entity: any) => entity === AgentHubTag ? repo : undefined };
        seeder.getAgentHubSeedModule = async () => module;

        const count = await seeder.seedAgentHubTags([
            { name: 'existing', moduleUserKey: 'example' },
            { name: 'new', moduleUserKey: 'example' },
        ], module);

        expect(count).toBe(2);
        expect(rows.get('existing').module).toBe(module);
        expect(rows.get('new')).toEqual({ name: 'new', module });
    });

    it('sets tag relations on existing skills, tools, and agents by tag name', async () => {
        const seeder = Object.create(ModuleMetadataSeederService.prototype) as any;
        const module = { id: 1, name: 'example' };
        const tag = { id: 10, name: 'research' };
        const rows = new Map<any, any>([
            [AgentSkillRegistry, { id: 2, name: 'skill', module, tags: [] }],
            [AgentToolRegistry, { id: 3, name: 'tool', module, tags: [] }],
            [AgentRegistry, { id: 4, name: 'agent', module, tags: [] }],
        ]);
        const registryRepo = (entity: any) => ({
            findOne: async () => rows.get(entity),
            delete: async () => undefined,
            save: async (row: any) => { rows.set(entity, row); return row; },
        });
        seeder.dataSource = { getRepository: (entity: any) => entity === AgentHubTag
            ? { findOneBy: async ({ name }: any) => name === tag.name ? tag : null }
            : registryRepo(entity) };
        seeder.getAgentHubSeedModule = async () => module;

        await seeder.seedAgentHubSkills([{ name: 'skill', tags: ['research'] }], module);
        await seeder.seedAgentHubTools([{ name: 'tool', sourceCode: '# test tool', tags: ['research'] }], module);
        await seeder.seedAgentHubAgents([{ name: 'agent', tags: ['research'],
            temperatureReasoningModel: 0, topPReasoningModel: 0.8, reasoningEffortReasoningModel: 'high',
            temperatureFastModel: null, topPFastModel: 1, reasoningEffortFastModel: 'low' }], module);
        expect(rows.get(AgentRegistry)).toMatchObject({ temperatureReasoningModel: 0, topPReasoningModel: 0.8,
            reasoningEffortReasoningModel: 'high', temperatureFastModel: null, topPFastModel: 1, reasoningEffortFastModel: 'low' });

        for (const entity of [AgentSkillRegistry, AgentToolRegistry, AgentRegistry]) {
            expect(rows.get(entity).tags).toEqual([tag]);
        }
    });

    it('links an existing agent by registry names without duplicating links', async () => {
        const seeder = Object.create(ModuleMetadataSeederService.prototype) as any;
        const module = { id: 1, name: 'example' };
        const agent = { id: 2, name: 'assistant', module };
        const skill = { id: 3, name: 'research' };
        const tool = { id: 4, name: 'search' };
        const skillLinks: any[] = [];
        const toolLinks: any[] = [];
        const agentRepo = { findOne: async () => agent, save: async () => agent };
        const skillRepo = { findOneBy: async () => skill };
        const toolRepo = { findOneBy: async () => tool };
        const agentSkillRepo = {
            delete: async () => { skillLinks.length = 0; },
            findOneBy: async () => skillLinks[0],
            create: (value: any) => value,
            save: async (value: any) => { skillLinks.push(value); return value; },
        };
        const agentToolRepo = {
            delete: async () => { toolLinks.length = 0; },
            findOneBy: async () => toolLinks[0],
            create: (value: any) => value,
            save: async (value: any) => { toolLinks.push(value); return value; },
        };
        const repositories = new Map<any, any>([
            [AgentRegistry, agentRepo], [AgentSkillRegistry, skillRepo], [AgentToolRegistry, toolRepo],
            [AgentSkill, agentSkillRepo], [AgentTool, agentToolRepo],
            [AgentRole, { delete: async () => undefined }],
        ]);
        seeder.dataSource = { getRepository: (entity: any) => repositories.get(entity) };
        seeder.getAgentHubSeedModule = async () => module;
        const records = [{
            name: 'assistant',
            agentSkills: [{ name: 'research', alwaysInclude: false }],
            agentTools: [{ name: 'search', requiresApproval: true }],
        }];

        await seeder.seedAgentHubAgents(records, module);
        await seeder.seedAgentHubAgents(records, module);

        expect(skillLinks).toEqual([{ agentRegistry: agent, agentSkillRegistry: skill, alwaysInclude: false }]);
        expect(toolLinks).toEqual([{ agentRegistry: agent, agentToolRegistry: tool, requiresApproval: true }]);
    });

    describe('tool groups', () => {
        const module = { id: 1, name: 'example' };
        const schema = [{ name: 'url', type: 'shortText', required: true }];
        const record = { name: 'jira', title: 'Jira', categories: ['Tracking'], configurationSchema: schema, tools: ['search'], moduleUserKey: 'example' };

        async function seed(existing: any, tool: any = { id: 7, name: 'search' }) {
            const seeder = Object.create(ModuleMetadataSeederService.prototype) as any;
            const save = jest.fn(async (value: any) => ({ id: 5, ...value }));
            const linkTool = jest.fn();
            const repositories = new Map<any, any>([
                [AgentToolGroup, { findOne: async () => existing, create: (value: any) => value, save }],
                [AgentToolRegistry, { findOneBy: async () => tool, update: linkTool }],
                [AgentToolCategory, { findOneBy: async () => null, create: (value: any) => value, save: async (value: any) => value }],
            ]);
            seeder.dataSource = { getRepository: (entity: any) => repositories.get(entity) };
            seeder.getAgentHubSeedModule = async () => module;
            await seeder.seedAgentHubToolGroups([record], module);
            return { group: save.mock.calls[0][0], linkTool };
        }

        it('creates a group with its categories, and links its tools by name', async () => {
            const { group, linkTool } = await seed(null);
            expect(group).toEqual({ name: 'jira', title: 'Jira', configurationSchema: JSON.stringify(schema), configured: false,
                module, categories: [{ name: 'Tracking', module }] });
            expect(linkTool).toHaveBeenCalledWith(7, { toolGroup: expect.objectContaining({ id: 5, name: 'jira' }) });
        });

        it('keeps the values saved in this environment', async () => {
            const saved = { id: 5, name: 'jira', configurationSchema: JSON.stringify(schema), configurationValues: '{"url":"https://acme.test"}', configured: true };
            expect((await seed(saved)).group).toMatchObject({ id: 5, configurationValues: saved.configurationValues, configured: true });
        });

        it('stops when a listed tool does not exist', async () => {
            await expect(seed(null, null)).rejects.toThrow('Cannot link tool group jira: tool search was not found.');
        });
    });

    it('skips the retired agent secret permissions of a role, and never sends an emptied list', async () => {
        const seeder = Object.create(ModuleMetadataSeederService.prototype) as any;
        const addPermissionsToRole = jest.fn();
        seeder.getSeedArray = (records: any[]) => records;
        seeder.timeOperation = async (_name: string, run: () => any) => run();
        seeder.roleService = { createRolesIfNotExists: async () => [], addPermissionsToRole };
        await seeder.seedRoles({ roles: [
            { name: 'Editor', permissions: ['AgentSecretController.create', { name: 'AgentToolController.create' }] },
            { name: 'Old', permissions: ['AgentSecretController.findMany'] },
        ] });
        expect(addPermissionsToRole.mock.calls).toEqual([['Editor', ['AgentToolController.create']]]);
    });
});
