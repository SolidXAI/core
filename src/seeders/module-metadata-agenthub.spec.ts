import { AgentRegistry } from '../entities/agent-registry.entity';
import { AgentHubTag } from '../entities/agent-hub-tag.entity';
import { AgentSkill } from '../entities/agent-skill.entity';
import { AgentSkillRegistry } from '../entities/agent-skill-registry.entity';
import { AgentTool } from '../entities/agent-tool.entity';
import { AgentRole } from '../entities/agent-role.entity';
import { AgentSecret } from '../entities/agent-secret.entity';
import { AgentToolRegistry } from '../entities/agent-tool-registry.entity';
import { RoleMetadata } from '../entities/role-metadata.entity';
import { Secret } from '../entities/secret.entity';
import { ModuleMetadataSeederService } from './module-metadata-seeder.service';

describe('AgentHub metadata seeding', () => {
    it('seeds tags, skills, tools, then agents', async () => {
        const seeder = Object.create(ModuleMetadataSeederService.prototype) as any;
        const order: string[] = [];
        seeder.getSeedArray = (records: any[]) => records;
        seeder.getModuleByUserKeyCached = async () => ({ id: 1, name: 'example' });
        seeder.seedAgentHubTags = async () => { order.push('tags'); return 1; };
        seeder.seedAgentHubSkills = async () => { order.push('skills'); return 1; };
        seeder.seedAgentHubTools = async () => { order.push('tools'); return 1; };
        seeder.seedAgentHubAgents = async () => { order.push('agents'); return 1; };

        await seeder.seedAgentHubRegistries({
            moduleMetadata: { name: 'example' },
            agenthubTags: [{}], agenthubSkills: [{}], agenthubTools: [{}], agenthubAgents: [{}],
        });

        expect(order).toEqual(['tags', 'skills', 'tools', 'agents']);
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
            [AgentRole, { delete: async () => undefined }], [AgentSecret, { delete: async () => undefined }],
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

    it('rejects cross-module hijacks, system/solidx spoofing, and reserved names in seeders', async () => {
        const seeder = Object.create(ModuleMetadataSeederService.prototype) as any;
        const otherModule = { id: 2, name: 'third-party' };
        const solidCore = { id: 1, name: 'solid-core' };
        const existingSystem = { id: 10, name: 'solidx-native', isSystem: true, module: solidCore };
        const existingOtherAgent = { id: 11, name: 'shared-agent', isSystem: false, module: { id: 3, name: 'other-mod' } };
        const existingSolidxTool = { id: 12, name: 'web_search', type: 'solidx', module: solidCore };
        const existingOtherSkill = { id: 13, name: 'custom-skill', type: 'custom', module: { id: 3, name: 'other-mod' } };

        const repos = new Map<any, any>([
            [AgentRegistry, {
                findOne: async ({ where }: any) => (
                    where.name === 'solidx-native' ? existingSystem
                        : where.name === 'shared-agent' ? existingOtherAgent
                        : null
                ),
            }],
            [AgentToolRegistry, {
                findOne: async ({ where }: any) => where.name === 'web_search' ? existingSolidxTool : null,
            }],
            [AgentSkillRegistry, {
                findOne: async ({ where }: any) => where.name === 'custom-skill' ? existingOtherSkill : null,
            }],
            [AgentHubTag, { findOneBy: async () => null }],
        ]);
        seeder.dataSource = { getRepository: (entity: any) => repos.get(entity) };
        seeder.getAgentHubSeedModule = async () => otherModule;

        await expect(seeder.seedAgentHubAgents([{ name: 'solidx-native' }], otherModule)).rejects.toThrow(/already owned by module/);
        await expect(seeder.seedAgentHubAgents([{ name: 'shared-agent' }], otherModule)).rejects.toThrow(/already owned by module/);
        await expect(seeder.seedAgentHubAgents([{ name: 'testhub' }], otherModule)).rejects.toThrow(/reserved system agent/);
        await expect(seeder.seedAgentHubAgents([{ name: 'spoofed', isSystem: true }], otherModule)).rejects.toThrow(/Cannot seed system agent/);

        await expect(seeder.seedAgentHubTools([{ name: 'web_search', sourceCode: 'x' }], otherModule)).rejects.toThrow(/already owned by module/);
        await expect(seeder.seedAgentHubTools([{ name: 'spoofed-tool', type: 'solidx', sourceCode: 'x' }], otherModule)).rejects.toThrow(/Cannot seed SolidX tool/);
        await expect(seeder.seedAgentHubTools([{ name: 'discover_mobile_elements', type: 'custom', sourceCode: 'x' }], otherModule)).rejects.toThrow(/reserved built-in tool/);

        await expect(seeder.seedAgentHubSkills([{ name: 'custom-skill', body: 'x' }], otherModule)).rejects.toThrow(/already owned by module/);
        await expect(seeder.seedAgentHubSkills([{ name: 'spoofed-skill', type: 'solidx', body: 'x' }], otherModule)).rejects.toThrow(/Cannot seed SolidX skill/);
        await expect(seeder.seedAgentHubSkills([{ name: 'mobile_app_discovery', type: 'custom', body: 'x' }], otherModule)).rejects.toThrow(/reserved built-in skill/);
    });

    it('preserves admin runtime config and existing AgentSecret links when re-seeding a system agent or partial agent', async () => {
        const seeder = Object.create(ModuleMetadataSeederService.prototype) as any;
        const solidCore = { id: 1, name: 'solid-core' };
        const existingSystem = {
            id: 99,
            name: 'solidx-native',
            title: 'Old Title',
            isSystem: true,
            reasoningModelKey: 'anthropic:claude-sonnet-4-5',
            fastModelKey: 'openai:gpt-4.1-mini',
            temperatureReasoningModel: 0.2,
            webhookUrl: 'https://hooks.example.com/done',
            status: 'active',
            module: solidCore,
            tags: [],
        };
        let savedAgent: any;
        const secretDelete = jest.fn();
        const repos = new Map<any, any>([
            [AgentRegistry, { findOne: async () => existingSystem, save: async (row: any) => { savedAgent = row; return row; } }],
            [AgentSkillRegistry, { findOneBy: async () => null }],
            [AgentToolRegistry, { findOneBy: async () => null }],
            [AgentSkill, { delete: jest.fn() }],
            [AgentTool, { delete: jest.fn() }],
            [AgentRole, { delete: jest.fn() }],
            [AgentSecret, { delete: secretDelete }],
            [RoleMetadata, {}],
            [Secret, {}],
        ]);
        seeder.dataSource = { getRepository: (entity: any) => repos.get(entity) };
        seeder.getAgentHubSeedModule = async () => solidCore;
        seeder.getAgentHubSeedTags = async () => [];

        await seeder.seedAgentHubAgents([{
            name: 'solidx-native',
            title: 'Updated Core Title',
            isSystem: false,
            reasoningModelKey: 'google:gemini-flash',
            fastModelKey: 'google:gemini-flash',
            temperatureReasoningModel: 0.9,
            webhookUrl: null,
            status: 'draft',
        }], solidCore);

        expect(secretDelete).not.toHaveBeenCalled();
        expect(savedAgent).toMatchObject({
            title: 'Updated Core Title',
            isSystem: true,
            reasoningModelKey: 'anthropic:claude-sonnet-4-5',
            fastModelKey: 'openai:gpt-4.1-mini',
            temperatureReasoningModel: 0.2,
            webhookUrl: 'https://hooks.example.com/done',
            status: 'active',
        });
    });
});
