import { BadRequestException } from '@nestjs/common';
import { AgentRegistryService, agentNameFromTitle } from './agent-registry.service';
import { ModuleMetadata } from '../entities/module-metadata.entity';
import { AgentToolRegistry } from '../entities/agent-tool-registry.entity';
import { AgentSkillRegistry } from '../entities/agent-skill-registry.entity';
import { RoleMetadata } from '../entities/role-metadata.entity';

describe('agent names from a display name', () => {
    it('makes a readable id', () => {
        expect(agentNameFromTitle('Support Assistant')).toBe('support-assistant');
        expect(agentNameFromTitle('  Café  Q&A — v2 ')).toBe('cafe-q-a-v2');
        expect(agentNameFromTitle('!!!')).toBe('agent');
    });
});

describe('creating an agent from a template', () => {
    function setup({ settings = {}, database = 'postgres', existingNames = [] as string[], roles = ['Admin'] } = {}) {
        const config = {
            solidXGenAiCodeBuilderConfig: JSON.stringify({
                providers: { openai: { type: 'openai', apiKey: 'sk-1' } },
                models: { default: { providerId: 'openai', model: 'gpt-x' } },
            }),
            agentHubDefaultModule: 'solid-core',
            ...settings,
        } as Record<string, unknown>;
        const rows: Record<string, any[]> = {
            [ModuleMetadata.name]: [{ id: 1, name: 'solid-core' }, { id: 2, name: 'crm' }],
            [AgentToolRegistry.name]: [{ id: 10, name: 'run_read_only_postgres' }, { id: 11, name: 'request_human_input' }],
            [AgentSkillRegistry.name]: [{ id: 20, name: 'postgres_query_assistant' }],
            [RoleMetadata.name]: [{ id: 7, name: 'Admin' }, { id: 8, name: 'Internal User' }],
        };
        const match = (row: any, where: any) => Object.entries(where).every(([key, value]: [string, any]) =>
            value && typeof value === 'object' && '_value' in value ? value._value.includes(row[key]) : row[key] === value);
        const entityManager = {
            connection: { options: { type: database } },
            getRepository: (entity: any) => ({
                findOne: async ({ where }: any) => rows[entity.name].find((row) => match(row, where)) ?? null,
                find: async ({ where }: any) => rows[entity.name].filter((row) => match(row, where)),
            }),
        };
        const service: any = Object.create(AgentRegistryService.prototype);
        service.entityManager = entityManager;
        service.repo = { findOne: async ({ where }: any) => existingNames.includes(where.name) ? { id: 1 } : null };
        service.moduleRef = { get: () => ({ getActiveUser: () => ({ roles }) }) };
        Object.defineProperty(service, 'settingService', { value: { getConfigValue: (key: string) => config[key] } });
        const saveDraft = jest.fn(async (_id: any, dto: any) => ({ id: 42, ...dto.agent }));
        service.saveDraft = saveDraft;
        return { service: service as AgentRegistryService, saveDraft };
    }

    it('uses the default model, default module, creator roles and the template links for this database', async () => {
        const { service, saveDraft } = setup();
        const result = await service.createFromTemplate({ templateKey: 'records-qa', title: 'Sales data' }, {});
        const [id, dto] = saveDraft.mock.calls[0];
        expect(id).toBeNull();
        expect(dto.agent).toEqual(expect.objectContaining({
            name: 'sales-data', title: 'Sales data', reasoningModelKey: 'openai:gpt-x', fastModelKey: null, moduleId: 1,
            stepLimit: 100, turnStepLimit: 20, costLimit: 3,
        }));
        expect(dto.agent.systemPrompt).toContain('read-only');
        expect(dto.links).toEqual({
            tools: [{ id: 10, requiresApproval: false }],
            skills: [{ id: 20, alwaysInclude: true }],
            roles: [7],
            secrets: [],
        });
        expect(result.missing).toEqual([]);
    });

    it('reports template tools or skills the registry does not have instead of failing', async () => {
        const { service } = setup({ database: 'mssql' });
        const result = await service.createFromTemplate({ templateKey: 'records-qa', title: 'Sales data' }, {});
        expect(result.missing).toEqual([{ kind: 'tool', name: 'run_read_only_mssql' }, { kind: 'skill', name: 'mssql_query_assistant' }]);
    });

    it('picks a free name, skipping taken and reserved ones', async () => {
        const { service, saveDraft } = setup({ existingNames: ['sales-data', 'sales-data-2'] });
        await service.createFromTemplate({ templateKey: 'blank', title: 'Sales data' }, {});
        expect(saveDraft.mock.calls[0][1].agent.name).toBe('sales-data-3');
        await service.createFromTemplate({ templateKey: 'blank', title: 'Testhub' }, {});
        expect(saveDraft.mock.calls[1][1].agent.name).toBe('testhub-2');
    });

    it('asks for a module when no default module is set, and uses the chosen one', async () => {
        const { service, saveDraft } = setup({ settings: { agentHubDefaultModule: '' } });
        await expect(service.createFromTemplate({ templateKey: 'blank', title: 'A' }, {})).rejects.toThrow(/Choose the module/);
        await service.createFromTemplate({ templateKey: 'blank', title: 'A', moduleId: 2 }, {});
        expect(saveDraft.mock.calls[0][1].agent.moduleId).toBe(2);
    });

    it('refuses without a provider key and default model, or with an unknown template', async () => {
        const noKey = setup({ settings: { solidXGenAiCodeBuilderConfig: JSON.stringify({ providers: { openai: { apiKey: '' } }, models: { default: { providerId: 'openai', model: 'gpt-x' } } }) } });
        await expect(noKey.service.createFromTemplate({ templateKey: 'blank', title: 'A' }, {})).rejects.toThrow(/default main model/);
        const { service } = setup();
        await expect(service.createFromTemplate({ templateKey: 'nope', title: 'A' }, {})).rejects.toThrow(BadRequestException);
    });

    it('lists the templates and the default module', () => {
        const { service } = setup();
        const { templates, defaultModule } = service.listTemplates();
        expect(templates.map((template) => template.key)).toEqual(['blank', 'records-qa', 'approval-workflow']);
        expect(defaultModule).toBe('solid-core');
    });

    it('says whether a default main model with a provider key is set, so the dialog can warn before Create', () => {
        expect(setup().service.listTemplates().mainModelReady).toBe(true);
        const unset = setup({ settings: { solidXGenAiCodeBuilderConfig: JSON.stringify({ providers: { google: { apiKey: 'k' } }, models: { default: { providerId: '', model: '' } } }) } });
        expect(unset.service.listTemplates().mainModelReady).toBe(false);
    });
});
