import { createHash } from 'crypto';
import { EntityManager } from 'typeorm';
import { AgentRegistry } from '../entities/agent-registry.entity';
import { AgentTool } from '../entities/agent-tool.entity';
import { AgentSkill } from '../entities/agent-skill.entity';
import { AgentSecret } from '../entities/agent-secret.entity';
import { AgentRole } from '../entities/agent-role.entity';

/**
 * Everything an agent runs on, captured when it is published. The AgentHub runtime runs this
 * snapshot, so editing the agent row or its links only changes the draft until the next publish.
 *
 * The shape and the checksum are a contract with the runtime (agenthub/persistence/snapshot.py and
 * config/source_db.py): keep both sides in step when this changes, and bump schemaVersion.
 * Deployment fields (runner, processes, cpu, memory) stay live and are not part of it.
 */
export const AGENT_CONFIG_SNAPSHOT_SCHEMA_VERSION = 1;

export interface AgentConfigSnapshot {
  schemaVersion: number;
  agent: {
    name: string; title: string; description: string | null; iconName: string | null;
    systemPrompt: string; requiredInputs: unknown[]; webhookUrl: string | null;
  };
  models: {
    main: AgentConfigSnapshotModel;
    fast: AgentConfigSnapshotModel;
  };
  limits: { stepLimit: number | null; turnStepLimit: number | null; costLimit: number | null };
  tools: Array<{ registryId: number; name: string; type: string; sourceCode: string; checksum: string | null; requiresApproval: boolean }>;
  skills: Array<{ registryId: number; name: string; description: string; body: string; tags: string[]; alwaysInclude: boolean }>;
  secrets: Array<{ secretId: number; envVarName: string | null }>;
  /** Informational: roles are applied live, so they are left out of the checksum. */
  roles: Array<{ roleId: number; name: string | null }>;
}

export interface AgentConfigSnapshotModel {
  key: string | null; temperature: number | null; topP: number | null; reasoningEffort: string | null;
}

const text = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const byName = (a: { name: string; registryId: number }, b: { name: string; registryId: number }) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : a.registryId - b.registryId;

function parseRequiredInputs(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Read the agent's draft (its row and live links) as a snapshot. */
export async function buildAgentConfigSnapshot(manager: EntityManager, agentId: number): Promise<AgentConfigSnapshot> {
  const agent = await manager.getRepository(AgentRegistry).findOne({ where: { id: agentId } });
  if (!agent) throw new Error(`Agent ${agentId} was not found.`);

  const [toolLinks, skillLinks, secretLinks, roleLinks] = await Promise.all([
    manager.getRepository(AgentTool).find({
      where: { agentRegistry: { id: agentId } }, relations: { agentToolRegistry: true },
    }),
    manager.getRepository(AgentSkill).find({
      where: { agentRegistry: { id: agentId } }, relations: { agentSkillRegistry: { tags: true } },
    }),
    manager.getRepository(AgentSecret).find({
      where: { agentRegistry: { id: agentId } }, relations: { secret: true },
    }),
    manager.getRepository(AgentRole).find({
      where: { agentRegistry: { id: agentId } }, relations: { roleMetadata: true },
    }),
  ]);

  // find() leaves out soft-deleted links and, through the inner relation, soft-deleted catalog rows.
  const tools = toolLinks.filter((link) => link.agentToolRegistry).map((link) => ({
    registryId: link.agentToolRegistry.id,
    name: link.agentToolRegistry.name,
    type: link.agentToolRegistry.type,
    sourceCode: link.agentToolRegistry.sourceCode ?? '',
    checksum: text(link.agentToolRegistry.checksum) || null,
    requiresApproval: Boolean(link.requiresApproval),
  })).sort(byName);

  const skills = skillLinks.filter((link) => link.agentSkillRegistry).map((link) => ({
    registryId: link.agentSkillRegistry.id,
    name: link.agentSkillRegistry.name,
    description: link.agentSkillRegistry.description ?? '',
    body: link.agentSkillRegistry.body ?? '',
    tags: (link.agentSkillRegistry.tags ?? []).map((tag) => tag.name).sort(),
    alwaysInclude: Boolean(link.alwaysInclude),
  })).sort(byName);

  const secrets = secretLinks.filter((link) => link.secret).map((link) => ({
    secretId: link.secret.id,
    envVarName: text(link.envVarName),
  })).sort((a, b) => (a.envVarName ?? '') < (b.envVarName ?? '') ? -1 : (a.envVarName ?? '') > (b.envVarName ?? '') ? 1 : a.secretId - b.secretId);

  const roles = roleLinks.filter((link) => link.roleMetadata).map((link) => ({
    roleId: link.roleMetadata.id,
    name: text(link.roleMetadata.name),
  })).sort((a, b) => a.roleId - b.roleId);

  return {
    schemaVersion: AGENT_CONFIG_SNAPSHOT_SCHEMA_VERSION,
    agent: {
      name: agent.name,
      title: agent.title,
      description: text(agent.description),
      iconName: text(agent.iconName),
      systemPrompt: agent.systemPrompt ?? '',
      requiredInputs: parseRequiredInputs(agent.requiredInputs),
      webhookUrl: text(agent.webhookUrl),
    },
    models: {
      main: {
        key: text(agent.reasoningModelKey),
        temperature: num(agent.temperatureReasoningModel),
        topP: num(agent.topPReasoningModel),
        reasoningEffort: text(agent.reasoningEffortReasoningModel),
      },
      fast: {
        key: text(agent.fastModelKey) || null,
        temperature: num(agent.temperatureFastModel),
        topP: num(agent.topPFastModel),
        reasoningEffort: text(agent.reasoningEffortFastModel),
      },
    },
    limits: { stepLimit: num(agent.stepLimit), turnStepLimit: num(agent.turnStepLimit), costLimit: num(agent.costLimit) },
    tools,
    skills,
    secrets,
    roles,
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>).sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

/** sha256 of the canonical snapshot without roles; the runtime computes the same value. */
export function agentConfigSnapshotChecksum(snapshot: AgentConfigSnapshot | Record<string, any>): string {
  const { roles: _roles, ...rest } = snapshot as Record<string, any>;
  return createHash('sha256').update(canonicalJson(rest), 'utf8').digest('hex');
}
