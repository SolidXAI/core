import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { AgentRegistry } from '../entities/agent-registry.entity';
import { AgentHubTag } from '../entities/agent-hub-tag.entity';
import { AgentSkill } from '../entities/agent-skill.entity';
import { AgentSkillRegistry } from '../entities/agent-skill-registry.entity';
import { AgentTool } from '../entities/agent-tool.entity';
import { AgentToolRegistry } from '../entities/agent-tool-registry.entity';
import { ModuleMetadataHelperService } from '../helpers/module-metadata-helper.service';
import { AgentRegistrySubscriber } from './agent-registry.subscriber';
import { AgentToolRegistrySubscriber } from './agent-tool-registry.subscriber';
import { AgentToolGroupSubscriber } from './agent-tool-group.subscriber';
import { AgentSkillRegistrySubscriber } from './agent-skill-registry.subscriber';
import { AgentHubTagSubscriber } from './agent-hub-tag.subscriber';
import { AgentSkillSubscriber } from './agent-skill.subscriber';
import { AgentToolSubscriber } from './agent-tool.subscriber';
import { SecretSubscriber } from './secret.subscriber';
import { AgentSecretSubscriber } from './agent-secret.subscriber';
import { AgentRoleSubscriber } from './agent-role.subscriber';

describe('AgentHub registry subscribers', () => {
    it.each(['Remove', 'SoftRemove'] as const)('removes registry metadata after %s when the entity ID is cleared', async (operation) => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-delete-'));
        const file = path.join(directory, 'metadata.json');
        try {
            const helper = { getModuleMetadataFilePath: async () => file };
            const manager = { getRepository: () => ({ findOne: async () => ({
                id: 1, name: 'delete-me', module: { name: 'example-module' },
            }), find: async () => [] }) };
            for (const [Subscriber, key] of [
                [AgentSkillRegistrySubscriber, 'agenthubSkills'],
                [AgentRegistrySubscriber, 'agenthubAgents'],
                [AgentToolRegistrySubscriber, 'agenthubTools'],
                [AgentToolGroupSubscriber, 'agenthubToolGroups'],
            ] as const) {
                for (const idSource of ['databaseEntity', 'entityId']) {
                    await fs.writeFile(file, JSON.stringify({ [key]: [{ name: 'delete-me' }, { name: 'keep-me' }] }));
                    const subscriber = new (Subscriber as any)({ subscribers: [] }, helper, {}, {});
                    const event = { entity: { id: 1 as number | undefined }, manager,
                        [idSource]: idSource === 'databaseEntity' ? { id: 1 } : 1 };
                    await subscriber[`before${operation}`](event as any);
                    event.entity.id = undefined;
                    await subscriber[`after${operation}`](event as any);
                    expect(JSON.parse(await fs.readFile(file, 'utf8'))[key]).toEqual([{ name: 'keep-me' }]);
                }
            }
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    });

    it.each(['Remove', 'SoftRemove'] as const)('refreshes agent link metadata after %s when the entity ID is cleared', async (operation) => {
        for (const [Subscriber, method] of [
            [AgentSkillSubscriber, 'writeAgentSkillsToMetadata'],
            [AgentToolSubscriber, 'writeAgentToolsToMetadata'],
            [AgentSecretSubscriber, 'writeAgentSecretsToMetadata'],
            [AgentRoleSubscriber, 'writeAgentRolesToMetadata'],
        ] as const) {
            for (const idSource of ['databaseEntity', 'entityId']) {
                const write = jest.fn().mockResolvedValue(undefined);
                const subscriber = new Subscriber({ subscribers: [] } as any, { [method]: write } as any);
                const manager = { getRepository: () => ({ findOne: async () => ({ agentRegistry: { id: 9 } }) }) };
                const event = { entity: { id: 1 as number | undefined }, manager,
                    [idSource]: idSource === 'databaseEntity' ? { id: 1 } : 1 };
                await subscriber[`before${operation}`](event as any);
                event.entity.id = undefined;
                await subscriber[`after${operation}`](event as any);
                expect(write).toHaveBeenCalledWith(9, manager);
                expect(write).toHaveBeenCalledTimes(1);
            }
        }
    });

    it.each([
        ['Remove', 'databaseEntity'], ['Remove', 'entityId'],
        ['SoftRemove', 'databaseEntity'], ['SoftRemove', 'entityId'],
    ] as const)('removes secret metadata after %s when the ID remains only in %s', async (operation, idSource) => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'secret-delete-'));
        const file = path.join(directory, 'metadata.json');
        try {
            await fs.writeFile(file, JSON.stringify({ secrets: [{ key: 'delete-me' }, { key: 'keep-me' }] }));
            const helper = { getModuleMetadataFilePath: async () => file };
            const manager = { getRepository: () => ({ findOne: async () => ({
                id: 1, key: 'delete-me', module: { name: 'example-module' },
            }), find: async () => [] }) };
            const subscriber = new SecretSubscriber({ subscribers: [] } as any, helper as any, {} as any);
            const event = { [idSource]: idSource === 'databaseEntity' ? { id: 1 } : 1, manager };
            await subscriber[`before${operation}`](event as any);
            await subscriber[`after${operation}`](event as any);
            expect(JSON.parse(await fs.readFile(file, 'utf8')).secrets).toEqual([{ key: 'keep-me' }]);
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    });

    it('keeps the file valid and applies every change when tools are deleted together', async () => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tool-bulk-delete-'));
        const file = path.join(directory, 'metadata.json');
        try {
            const names = ['one', 'two', 'three', 'four', 'five'];
            const filler = Array.from({ length: 2000 }, (_, index) => ({ name: `keep-${index}`, description: 'x'.repeat(300) }));
            await fs.writeFile(file, JSON.stringify({ agenthubTools: [...filler, ...names.map((name) => ({ name, description: name.repeat(200) }))] }));
            const helper = { getModuleMetadataFilePath: async () => file };
            const manager = { getRepository: () => ({
                findOne: async ({ where }: any) => ({ id: where.id, name: names[where.id - 1], module: { name: 'example-module' } }),
                find: async () => [],
            }) };
            const subscriber = new AgentToolRegistrySubscriber({ subscribers: [] } as any, helper as any, {} as any, {} as any);
            await Promise.all(names.map(async (_, index) => {
                const event = { entityId: index + 1, manager } as any;
                await subscriber.beforeRemove(event);
                await subscriber.afterRemove(event);
            }));
            const left = JSON.parse(await fs.readFile(file, 'utf8')).agenthubTools;
            expect(left).toHaveLength(filler.length);
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    });

    describe('tool groups', () => {
        const module = { name: 'example-module' };
        const group = {
            id: 5, name: 'jira', title: 'Jira', iconName: 'bug_report', description: 'Issues', module, categories: [{ name: 'Tracking' }],
            configurationSchema: '[{"name":"url","type":"shortText"}]', configurationValues: '{"url":"https://acme.test"}',
            tools: [{ name: 'search', module }, { name: 'create', module }, { name: 'built_in', module: { name: 'solid-core' } }],
        };

        it.each(['afterInsert', 'afterUpdate'] as const)('writes the group with its tool names, without saved values, on %s', async (hook) => {
            const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tool-group-'));
            const file = path.join(directory, 'metadata.json');
            try {
                await fs.writeFile(file, JSON.stringify({ agenthubToolGroups: hook === 'afterUpdate' ? [{ name: 'jira', tools: [] }] : [] }));
                const subscriber = new AgentToolGroupSubscriber({ subscribers: [] } as any, { getModuleMetadataFilePath: async () => file } as any);
                await subscriber[hook]({ entity: { id: 5 }, manager: { getRepository: () => ({ findOne: async () => group }) } } as any);
                expect(JSON.parse(await fs.readFile(file, 'utf8')).agenthubToolGroups).toEqual([{
                    name: 'jira', title: 'Jira', iconName: 'bug_report', description: 'Issues', categories: ['Tracking'],
                    configurationSchema: [{ name: 'url', type: 'shortText' }], tools: ['create', 'search'], moduleUserKey: 'example-module',
                }]);
            } finally {
                await fs.rm(directory, { recursive: true, force: true });
            }
        });

        it('writes the groups again when a tool is created, moved, renamed or deleted, and only then', async () => {
            const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tool-group-tools-'));
            const file = path.join(directory, 'a', 'metadata', 'metadata.json');
            try {
                await fs.mkdir(path.dirname(file), { recursive: true });
                await fs.writeFile(file, '{}');
                let tool: any = { id: 1, name: 'search', module, toolGroup: { id: 5 } };
                const manager = { getRepository: () => ({ findOne: async () => tool, find: async () => [] }) };
                const writeGroupToMetadata = jest.fn();
                const subscriber = new AgentToolRegistrySubscriber({ subscribers: [] } as any, { getModuleMetadataFilePath: async () => file } as any,
                    {} as any, { writeGroupToMetadata } as any);
                const event = { entity: { id: 1 }, entityId: 1, manager } as any;
                const written = () => writeGroupToMetadata.mock.calls.splice(0).map(([id]) => id);
                const change = async (changes: any) => {
                    await subscriber.beforeUpdate(event);
                    tool = { ...tool, ...changes };
                    await subscriber.afterUpdate(event);
                    return written();
                };

                await subscriber.afterInsert(event);
                expect(written()).toEqual([5]);
                expect(await change({ description: 'New text' })).toEqual([]);
                expect(await change({ name: 'find' })).toEqual([5]);
                expect(await change({ toolGroup: { id: 6 } })).toEqual([5, 6]);
                await subscriber.beforeRemove(event);
                await subscriber.afterRemove(event);
                expect(written()).toEqual([6]);
            } finally {
                await fs.rm(directory, { recursive: true, force: true });
            }
        });
    });

    it('keeps digits in module metadata paths', async () => {
        const helper = new ModuleMetadataHelperService({} as any);
        expect(await helper.getModuleMetadataFilePath('thing7-agent-registry')).toBe(
            path.resolve(process.cwd(), 'src/thing7-agent-registry/metadata/thing7-agent-registry-metadata.json'),
        );
    });

    it.each(['afterInsert', 'afterUpdate'] as const)('writes tag, agent, tool, and skill fields on %s', async (hook) => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agenthub-metadata-'));
        const file = path.join(directory, 'thing7-agent-registry-metadata.json');
        try {
            await fs.writeFile(file, JSON.stringify({
                agenthubTags: hook === 'afterUpdate' ? [{ name: 'research' }] : [],
                agenthubAgents: hook === 'afterUpdate' ? [{
                    name: 'assistant',
                    tags: ['old'],
                    agentSkills: [{ name: 'research', alwaysInclude: true }],
                    agentTools: [{ name: 'search', requiresApproval: false }],
                }] : [],
                agenthubTools: hook === 'afterUpdate' ? [{ name: 'search', tags: ['old'] }] : [],
                agenthubSkills: hook === 'afterUpdate' ? [{ name: 'research', tags: ['old'] }] : [],
            }));
            const helper = {
                getModuleMetadataFilePath: async () => file,
                getModuleMetadataConfiguration: async () => JSON.parse(await fs.readFile(file, 'utf8')),
            };
            const rows = new Map<any, any>([
                [AgentHubTag, { name: 'research' }],
                [AgentRegistry, {
                    name: 'assistant', title: 'Assistant', systemPrompt: 'Updated persona', requiredInputs: '[]',
                    reasoningModelKey: 'provider:reasoning', fastModelKey: 'provider:fast', status: 'draft',
                    stepLimit: 100, turnStepLimit: 20, costLimit: 3,
                    temperatureReasoningModel: '0', topPReasoningModel: '0.9', reasoningEffortReasoningModel: 'high',
                    temperatureFastModel: null, topPFastModel: '1', reasoningEffortFastModel: null,
                    agentSkills: [{ agentSkillRegistry: { name: 'research' }, alwaysInclude: true }],
                    agentTools: [{ agentToolRegistry: { name: 'search' }, requiresApproval: false }],
                }],
                [AgentToolRegistry, { name: 'search', type: 'custom', sourceCode: 'print(1)', checksum: 'abc', status: 'inactive' }],
                [AgentSkillRegistry, { name: 'research', type: 'custom', body: '# Updated skill' }],
            ]);
            const manager = { getRepository: (target: any) => ({ findOne: async () => ({ ...rows.get(target), module: { name: 'thing7-agent-registry' }, tags: [{ name: 'new' }] }) }) };
            for (const [target, Subscriber] of [
                // AgentHubTagSubscriber has no update hooks: tags are only created and deleted.
                ...(hook === 'afterInsert' ? [[AgentHubTag, AgentHubTagSubscriber] as const] : []),
                [AgentRegistry, AgentRegistrySubscriber],
                [AgentToolRegistry, AgentToolRegistrySubscriber],
                [AgentSkillRegistry, AgentSkillRegistrySubscriber],
            ] as const) {
                const subscriber = new (Subscriber as any)({ subscribers: [] }, helper, {}, {});
                await subscriber[hook]({ entity: { id: 1 }, metadata: { target }, manager } as any);
            }
            const metadata = JSON.parse(await fs.readFile(file, 'utf8'));
            expect(metadata.agenthubTags).toEqual(hook === 'afterInsert'
                ? [{ name: 'research', moduleUserKey: 'thing7-agent-registry' }]
                : [{ name: 'research' }]);
            expect(metadata.agenthubAgents[0].systemPrompt).toBe('Updated persona');
            expect(metadata.agenthubAgents[0]).toMatchObject({ temperatureReasoningModel: 0, topPReasoningModel: 0.9,
                reasoningEffortReasoningModel: 'high', temperatureFastModel: null, topPFastModel: 1, reasoningEffortFastModel: null });
            if (hook === 'afterUpdate') {
                expect(metadata.agenthubAgents[0].agentSkills).toEqual([{ name: 'research', alwaysInclude: true }]);
                expect(metadata.agenthubAgents[0].agentTools).toEqual([{ name: 'search', requiresApproval: false }]);
            }
            expect(metadata.agenthubTools[0].sourceCode).toBeUndefined();
            expect(await fs.readFile(path.join(path.dirname(directory), 'agent-hub/tools/search.py'), 'utf8')).toBe('print(1)');
            expect(metadata.agenthubSkills[0].body).toBe('# Updated skill');
            expect(metadata.agenthubAgents[0].tags).toEqual(['new']);
            expect(metadata.agenthubTools[0].tags).toEqual(['new']);
            expect(metadata.agenthubSkills[0].tags).toEqual(['new']);
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    });

    it.each([
        [AgentRegistry, AgentRegistrySubscriber, 'agenthubAgents'],
        [AgentToolRegistry, AgentToolRegistrySubscriber, 'agenthubTools'],
        [AgentSkillRegistry, AgentSkillRegistrySubscriber, 'agenthubSkills'],
    ] as const)('removes the last tag from %s metadata', async (entity, Subscriber, key) => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agenthub-tags-'));
        const file = path.join(directory, 'module-metadata.json');
        try {
            await fs.writeFile(file, JSON.stringify({ [key]: [{ name: 'example', tags: ['old'] }] }));
            const helper = {
                getModuleMetadataFilePath: async () => file,
                getModuleMetadataConfiguration: async () => JSON.parse(await fs.readFile(file, 'utf8')),
            };
            const manager = { getRepository: () => ({ findOne: async () => ({
                name: 'example', module: { name: 'example-module' }, tags: [], costLimit: 3,
            }) }) };
            const subscriber = new (Subscriber as any)({ subscribers: [] }, helper, {}, {});
            await subscriber.afterUpdate({ entity: { id: 1 }, manager } as any);
            expect(JSON.parse(await fs.readFile(file, 'utf8'))[key][0].tags).toEqual([]);
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    });

    it('syncs agent skill and tool links by name, including removal', async () => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agenthub-links-'));
        const file = path.join(directory, 'module-metadata.json');
        try {
            await fs.writeFile(file, JSON.stringify({ agenthubAgents: [{ name: 'assistant' }] }));
            const helper = {
                getModuleMetadataFilePath: async () => file,
                getModuleMetadataConfiguration: async () => JSON.parse(await fs.readFile(file, 'utf8')),
            };
            const links = new Map<any, any[]>([
                [AgentSkill, [
                    { agentSkillRegistry: { name: 'writing' }, alwaysInclude: true },
                    { agentSkillRegistry: { name: 'research' }, alwaysInclude: false },
                ]],
                [AgentTool, [{ agentToolRegistry: { name: 'search' }, requiresApproval: true }]],
            ]);
            const manager = {
                getRepository: (entity: any) => entity === AgentRegistry
                    ? { findOne: async () => ({ name: 'assistant', module: { name: 'example-module' } }) }
                    : { find: async () => links.get(entity) },
            };
            const subscriber = new AgentRegistrySubscriber({ subscribers: [] } as any, helper as any);

            await subscriber.writeAgentSkillsToMetadata(1, manager as any);
            await subscriber.writeAgentToolsToMetadata(1, manager as any);
            let metadata = JSON.parse(await fs.readFile(file, 'utf8'));
            expect(metadata.agenthubAgents[0].agentSkills).toEqual([
                { name: 'research', alwaysInclude: false },
                { name: 'writing', alwaysInclude: true },
            ]);
            expect(metadata.agenthubAgents[0].agentTools).toEqual([
                { name: 'search', requiresApproval: true },
            ]);

            links.set(AgentSkill, []);
            await subscriber.writeAgentSkillsToMetadata(1, manager as any);
            metadata = JSON.parse(await fs.readFile(file, 'utf8'));
            expect(metadata.agenthubAgents[0].agentSkills).toEqual([]);
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    });

    it('skips proposed agents on insert and update, then writes them once they become draft', async () => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agenthub-proposed-'));
        const file = path.join(directory, 'module-metadata.json');
        try {
            await fs.writeFile(file, JSON.stringify({ agenthubAgents: [] }));
            const helper = { getModuleMetadataFilePath: async () => file };
            const agent = { id: 1, name: 'suggested', title: 'Suggested', status: 'proposed', costLimit: 3, module: { name: 'example-module' }, tags: [] };
            const manager = { getRepository: () => ({ findOne: async () => ({ ...agent }) }) };
            const subscriber = new AgentRegistrySubscriber({ subscribers: [] } as any, helper as any);

            await subscriber.afterInsert({ entity: { id: 1 }, manager } as any);
            await subscriber.beforeUpdate({ entity: { id: 1 }, manager } as any);
            await subscriber.afterUpdate({ entity: { id: 1 }, manager } as any);
            expect(JSON.parse(await fs.readFile(file, 'utf8')).agenthubAgents).toEqual([]);

            agent.status = 'draft';
            await subscriber.beforeUpdate({ entity: { id: 1 }, manager } as any);
            await subscriber.afterUpdate({ entity: { id: 1 }, manager } as any);
            expect(JSON.parse(await fs.readFile(file, 'utf8')).agenthubAgents).toEqual([
                expect.objectContaining({ name: 'suggested', title: 'Suggested', moduleUserKey: 'example-module' }),
            ]);
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    });

});
