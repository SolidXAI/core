import { AgentRegistryService } from './agent-registry.service';
import { AgentRegistry } from '../entities/agent-registry.entity';
import { AgentConfigVersion } from '../entities/agent-config-version.entity';
import { AgentTool } from '../entities/agent-tool.entity';
import { AgentSkill } from '../entities/agent-skill.entity';
import { AgentSecret } from '../entities/agent-secret.entity';
import { AgentRole } from '../entities/agent-role.entity';

describe('agent publish with stored configurations', () => {
    let service: AgentRegistryService;
    let agent: any;
    let versions: any[];
    let manager: any;

    beforeEach(() => {
        agent = { id: 5, name: 'helper', title: 'Helper', systemPrompt: 'v1', requiredInputs: '[]', reasoningModelKey: 'openai:gpt',
            fastModelKey: null, stepLimit: 100, turnStepLimit: 20, costLimit: 3, status: 'draft', configVersion: 1, publishedVersionId: null };
        versions = [];
        const empty = { find: async () => [] };
        const agentRepo = { findOne: async () => agent, save: jest.fn(async (value: any) => value) };
        const versionRepo = {
            findOne: async ({ where, order }: any) => {
                if (where?.id) return versions.find((version) => version.id === where.id) ?? null;
                const own = versions.filter((version) => version.agentRegistry.id === where.agentRegistry.id);
                return order ? own.sort((a, b) => b.versionNumber - a.versionNumber)[0] ?? null : own[0] ?? null;
            },
            create: (value: any) => value,
            save: jest.fn(async (value: any) => { const row = { ...value, id: versions.length + 100, createdAt: new Date() }; versions.push(row); return row; }),
        };
        const repos = new Map<any, any>([[AgentRegistry, agentRepo], [AgentConfigVersion, versionRepo],
            [AgentTool, empty], [AgentSkill, empty], [AgentSecret, empty], [AgentRole, empty]]);
        manager = { getRepository: (entity: any) => repos.get(entity) };
        service = Object.create(AgentRegistryService.prototype);
        Object.assign(service, { entityManager: { transaction: (callback: any) => callback(manager) } });
    });

    it('stores a snapshot and points the agent at it', async () => {
        const result = await service.activate(5, { name: 'first' });
        expect(versions).toHaveLength(1);
        expect(versions[0].config.agent.systemPrompt).toBe('v1');
        expect(versions[0].configChecksum).toMatch(/^[0-9a-f]{64}$/);
        expect(result).toEqual(expect.objectContaining({ status: 'active', publishedVersionId: versions[0].id, configVersion: versions[0].versionNumber }));
    });

    it('refuses to publish an unchanged draft and publishes the next version after an edit', async () => {
        await service.activate(5);
        await expect(service.activate(5)).rejects.toThrow(/Nothing to publish/);
        agent.systemPrompt = 'v2';
        await service.activate(5);
        expect(versions.map((version) => version.versionNumber)).toEqual([1, 2]);
        expect(agent.publishedVersionId).toBe(versions[1].id);
    });

    it('turns a disabled agent back on without a new version when nothing changed', async () => {
        await service.activate(5);
        agent.status = 'disabled';
        await service.activate(5);
        expect(versions).toHaveLength(1);
        expect(agent.status).toBe('active');
    });

    it('restores an older version as a new version without rewriting history', async () => {
        await service.activate(5);
        agent.systemPrompt = 'v2';
        await service.activate(5);
        await service.restoreVersion(5, versions[0].id, { resetDraft: false });
        expect(versions.map((version) => version.versionNumber)).toEqual([1, 2, 3]);
        expect(versions[2].config).toEqual(versions[0].config);
        expect(versions[2].name).toMatch(/^Restore of v1_/);
        expect(agent.publishedVersionId).toBe(versions[2].id);
    });

    it('refuses to restore a version published before configurations were stored', async () => {
        versions.push({ id: 1, versionNumber: 1, config: null, agentRegistry: { id: 5 } });
        await expect(service.restoreVersion(5, 1)).rejects.toThrow(/before AgentHub stored configurations/);
    });
});
