import { createHash } from 'crypto';
import { agentConfigSnapshotChecksum, buildAgentConfigSnapshot } from './agent-config-snapshot';
import { compareAgentSnapshots, diffAgentSnapshots } from './agent-snapshot-comparison';
import { AgentRegistry } from '../entities/agent-registry.entity';
import { AgentTool } from '../entities/agent-tool.entity';
import { AgentSkill } from '../entities/agent-skill.entity';
import { AgentSecret } from '../entities/agent-secret.entity';
import { AgentRole } from '../entities/agent-role.entity';

function managerFor(state: any) {
    const repos = new Map<any, any>([
        [AgentRegistry, { findOne: async () => state.agent }],
        [AgentTool, { find: async () => state.tools }],
        [AgentSkill, { find: async () => state.skills }],
        [AgentSecret, { find: async () => state.secrets }],
        [AgentRole, { find: async () => state.roles }],
    ]);
    return { getRepository: (entity: any) => repos.get(entity) } as any;
}

function baseState() {
    return {
        agent: {
            id: 7, name: 'support', title: 'Support', description: null, iconName: null, systemPrompt: 'Be kind.',
            requiredInputs: '[{"name":"ticket","dataType":"string"}]', webhookUrl: null,
            reasoningModelKey: 'openai:gpt', fastModelKey: null, temperatureReasoningModel: '0.70', topPReasoningModel: null,
            reasoningEffortReasoningModel: null, temperatureFastModel: null, topPFastModel: null, reasoningEffortFastModel: null,
            stepLimit: 100, turnStepLimit: 20, costLimit: '3.00',
        },
        tools: [
            { requiresApproval: true, agentToolRegistry: { id: 2, name: 'zeta', type: 'custom', sourceCode: 'z', checksum: null } },
            { requiresApproval: false, agentToolRegistry: { id: 1, name: 'alpha', type: 'custom', sourceCode: 'a', checksum: 'c1' } },
            { requiresApproval: false, agentToolRegistry: null }, // catalog row soft-deleted
        ],
        skills: [{ alwaysInclude: true, agentSkillRegistry: { id: 4, name: 'faq', description: 'd', body: 'b', tags: [{ name: 'y' }, { name: 'x' }] } }],
        secrets: [{ envVarName: 'API_KEY', secret: { id: 3 } }],
        roles: [{ roleMetadata: { id: 2, name: 'Internal User' } }],
    };
}

describe('agent config snapshot', () => {
    it('captures the draft with sorted links, parsed inputs and numeric decimals', async () => {
        const snapshot = await buildAgentConfigSnapshot(managerFor(baseState()), 7);
        expect(snapshot.tools.map((tool) => tool.name)).toEqual(['alpha', 'zeta']);
        expect(snapshot.skills[0].tags).toEqual(['x', 'y']);
        expect(snapshot.agent.requiredInputs).toEqual([{ name: 'ticket', dataType: 'string' }]);
        expect(snapshot.models.main.temperature).toBe(0.7);
        expect(snapshot.limits.costLimit).toBe(3);
        expect(snapshot.models.fast.key).toBeNull();
        expect(snapshot.secrets).toEqual([{ secretId: 3, envVarName: 'API_KEY' }]);
        expect(snapshot.roles).toEqual([{ roleId: 2, name: 'Internal User' }]);
    });

    it('gives the same checksum for an unchanged agent and a new one for any change', async () => {
        const first = agentConfigSnapshotChecksum(await buildAgentConfigSnapshot(managerFor(baseState()), 7));
        expect(agentConfigSnapshotChecksum(await buildAgentConfigSnapshot(managerFor(baseState()), 7))).toBe(first);

        const prompt = baseState(); prompt.agent.systemPrompt = 'Be brief.';
        const tool = baseState(); tool.tools[0].agentToolRegistry!.sourceCode = 'z2';
        const approval = baseState(); approval.tools[1].requiresApproval = true;
        const secret = baseState(); secret.secrets[0].envVarName = 'OTHER';
        for (const state of [prompt, tool, approval, secret]) {
            expect(agentConfigSnapshotChecksum(await buildAgentConfigSnapshot(managerFor(state), 7))).not.toBe(first);
        }
    });

    it('leaves roles out of the checksum because they apply live', async () => {
        const first = agentConfigSnapshotChecksum(await buildAgentConfigSnapshot(managerFor(baseState()), 7));
        const roles = baseState(); roles.roles = [];
        expect(agentConfigSnapshotChecksum(await buildAgentConfigSnapshot(managerFor(roles), 7))).toBe(first);
    });

    it('hashes canonical JSON with sorted keys, the same way the runtime does', () => {
        const snapshot = { schemaVersion: 1, b: { y: 2, x: 'é' }, a: [1, 2.5], roles: [{ roleId: 1 }] };
        const expected = createHash('sha256').update('{"a":[1,2.5],"b":{"x":"é","y":2},"schemaVersion":1}', 'utf8').digest('hex');
        expect(agentConfigSnapshotChecksum(snapshot)).toBe(expected);
    });
});

describe('snapshot comparison', () => {
    it('reports prompt, tool, skill, model and secret differences without the audit log', async () => {
        const older = await buildAgentConfigSnapshot(managerFor(baseState()), 7);
        const state = baseState();
        state.agent.systemPrompt = 'Be brief.';
        state.agent.reasoningModelKey = 'anthropic:claude';
        state.tools[0].agentToolRegistry!.sourceCode = 'z2';
        state.skills = [];
        state.secrets[0].envVarName = 'TOKEN';
        const newer = await buildAgentConfigSnapshot(managerFor(state), 7);

        const sections = compareAgentSnapshots(older, newer);
        expect(sections.systemPrompt.status).toBe('changed');
        expect(sections.tools.rows.find((row) => row.id === '2')?.status).toBe('changed');
        expect(sections.tools.rows.find((row) => row.id === '1')?.status).toBe('matched');
        expect(sections.skills.rows).toEqual([expect.objectContaining({ id: '4', status: 'removed' })]);
        expect(sections.modelConfiguration.groups[0].status).toBe('changed');
        expect(sections.generalConfiguration.fields.find((field) => field.key === 'secrets'))
            .toEqual(expect.objectContaining({ status: 'changed', left: 'API_KEY', right: 'TOKEN' }));

        expect(diffAgentSnapshots(older, newer, 'systemPrompt')).toEqual(expect.objectContaining({ oldValue: 'Be kind.', newValue: 'Be brief.' }));
        const toolDiff = diffAgentSnapshots(older, newer, 'tool:2');
        expect(toolDiff.rows).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'sourceCode', oldValue: 'z', newValue: 'z2' })]));
    });
});
