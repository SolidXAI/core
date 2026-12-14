import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ModuleRef  } from "@nestjs/core";
import { EntityManager, In, IsNull } from 'typeorm';
import { CRUDService } from './crud.service';
import { AgentRegistry } from '../entities/agent-registry.entity';
import { AgentRegistryRepository } from '../repository/agent-registry.repository';
import { AgentConfigVersion } from '../entities/agent-config-version.entity';
import { ActivateAgentRegistryDto } from '../dtos/activate-agent-registry.dto';
import { UpdateAgentDeploymentDto } from '../dtos/update-agent-deployment.dto';
import { buildAgentConfigVersionName } from '../helpers/agent-config-version-name';
import { agentConfigSnapshotChecksum, buildAgentConfigSnapshot } from '../helpers/agent-config-snapshot';
import { RestoreAgentConfigVersionDto } from '../dtos/restore-agent-config-version.dto';
import { AgentTool } from '../entities/agent-tool.entity';
import { AgentSkill } from '../entities/agent-skill.entity';
import { AgentSecret } from '../entities/agent-secret.entity';
import { AgentToolRegistry } from '../entities/agent-tool-registry.entity';
import { AgentSkillRegistry } from '../entities/agent-skill-registry.entity';
import { Secret } from '../entities/secret.entity';
import { AgentRole } from '../entities/agent-role.entity';
import { RoleMetadata } from '../entities/role-metadata.entity';
import { UpdateAgentLinksDto } from '../dtos/update-agent-links.dto';
import { SaveAgentDraftDto } from '../dtos/save-agent-draft.dto';

type LinkInput = { id: number; fields: Record<string, any> };
type ParsedAgentLinks = { skills: LinkInput[]; tools: LinkInput[]; roles: LinkInput[]; secrets: LinkInput[] };
import { normalizeAgentRequiredInputs } from '../helpers/agent-required-inputs';
import { ModuleMetadataHelperService } from '../helpers/module-metadata-helper.service';
import type { SolidCoreSetting } from './settings/default-settings-provider.service';
import { RequestContextService } from './request-context.service';
import { ModuleMetadata } from '../entities/module-metadata.entity';
import { CreateAgentFromTemplateDto } from '../dtos/create-agent-from-template.dto';
import agentTemplateCatalog from '../helpers/agent-templates.json';

type AgentTemplateLink = { name: string; database?: string };
type AgentTemplate = {
  key: string; title: string; description: string; iconName: string; systemPrompt: string;
  tools: AgentTemplateLink[]; skills: AgentTemplateLink[];
};
const AGENT_TEMPLATES = (agentTemplateCatalog as { templates: AgentTemplate[] }).templates;

/** A readable, unique-looking agent id from a display name: "Support Assistant" becomes "support-assistant". */
export function agentNameFromTitle(title: string): string {
  const slug = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/g, '');
  return slug || 'agent';
}
import { syncEntityTagsToModuleMetadataJson } from '../subscribers/agenthub-metadata-sync.util';

const RESERVED_AGENT_NAMES = new Set(['solidx-native', 'testhub']);

function assertNotReservedName(name: any): void {
  if (typeof name === 'string' && RESERVED_AGENT_NAMES.has(name.trim().toLowerCase())) {
    throw new BadRequestException(`"${name}" is a reserved built-in agent name.`);
  }
}

@Injectable()
export class AgentRegistryService extends CRUDService<AgentRegistry> implements OnModuleInit {
  private readonly logger = new Logger(AgentRegistryService.name);
  constructor(
    @InjectEntityManager("default")
    readonly entityManager: EntityManager,
    readonly repo: AgentRegistryRepository,
    readonly moduleRef: ModuleRef,
      
 ) {
   super(entityManager, repo, 'agentRegistry', 'agent-hub', moduleRef);
 }

  async onModuleInit(): Promise<void> {
    if (typeof this.entityManager?.query !== 'function') return;
    try {
      const dbType = this.entityManager.connection?.options?.type;
      if (dbType === 'postgres') {
        await this.entityManager.query(
          `DO $$ BEGIN IF to_regclass('ss_agent_registry') IS NOT NULL THEN ALTER TABLE "ss_agent_registry" ADD COLUMN IF NOT EXISTS "is_builtin" boolean NOT NULL DEFAULT false; END IF; END $$;`,
        );
      } else if (dbType === 'mssql') {
        await this.entityManager.query(
          `IF OBJECT_ID('ss_agent_registry', 'U') IS NOT NULL AND COL_LENGTH('ss_agent_registry', 'is_builtin') IS NULL BEGIN ALTER TABLE [ss_agent_registry] ADD [is_builtin] bit NOT NULL DEFAULT 0 END`,
        );
      }
    } catch (err: any) {
      this.logger.warn(`Could not ensure is_builtin column on ss_agent_registry: ${err?.message ?? err}`);
    }
    try {
      const dbType = this.entityManager.connection?.options?.type;
      // The fast model became optional; existing databases still have the column as NOT NULL.
      if (dbType === 'postgres') {
        await this.entityManager.query(
          `DO $$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'ss_agent_registry' AND column_name = 'fast_model_key' AND is_nullable = 'NO') THEN ALTER TABLE "ss_agent_registry" ALTER COLUMN "fast_model_key" DROP NOT NULL; END IF; END $$;`,
        );
      } else if (dbType === 'mssql') {
        await this.entityManager.query(
          `DECLARE @type nvarchar(200); SELECT @type = DATA_TYPE + CASE WHEN CHARACTER_MAXIMUM_LENGTH = -1 THEN '(max)' WHEN CHARACTER_MAXIMUM_LENGTH IS NOT NULL THEN '(' + CAST(CHARACTER_MAXIMUM_LENGTH AS nvarchar(20)) + ')' ELSE '' END FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'ss_agent_registry' AND COLUMN_NAME = 'fast_model_key' AND IS_NULLABLE = 'NO'; IF @type IS NOT NULL EXEC('ALTER TABLE [ss_agent_registry] ALTER COLUMN [fast_model_key] ' + @type + ' NULL');`,
        );
      }
    } catch (err: any) {
      this.logger.warn(`Could not make fast_model_key optional on ss_agent_registry: ${err?.message ?? err}`);
    }
    if (!(await this.ensureSnapshotColumns())) return;
    await this.backfillPublishedSnapshots();
  }

  /** Published snapshots: add the columns on databases that don't run TypeORM synchronize. */
  private async ensureSnapshotColumns(): Promise<boolean> {
    const dbType = this.entityManager.connection?.options?.type;
    const columns: Array<[string, string, string, string]> = [
      // table, column, postgres type, mssql type
      ['ss_agent_config_version', 'config', 'text', 'nvarchar(max)'],
      ['ss_agent_config_version', 'config_checksum', 'varchar', 'nvarchar(255)'],
      ['ss_agent_registry', 'published_version_id', 'integer', 'int'],
      ['ss_agent_process', 'preview_user_id', 'integer', 'int'],
      ['ss_agent_process', 'preview_checksum', 'varchar', 'nvarchar(255)'],
    ];
    try {
      for (const [table, column, pgType, msType] of columns) {
        if (dbType === 'postgres') {
          await this.entityManager.query(
            `DO $$ BEGIN IF to_regclass('${table}') IS NOT NULL THEN ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "${column}" ${pgType} NULL; END IF; END $$;`,
          );
        } else if (dbType === 'mssql') {
          await this.entityManager.query(
            `IF OBJECT_ID('${table}', 'U') IS NOT NULL AND COL_LENGTH('${table}', '${column}') IS NULL BEGIN ALTER TABLE [${table}] ADD [${column}] ${msType} NULL END`,
          );
        }
      }
      return true;
    } catch (err: any) {
      this.logger.warn(`Could not add the published configuration columns: ${err?.message ?? err}`);
      return false;
    }
  }

  override async create(createDto: any, files: Express.Multer.File[] = [], solidRequestContext: any = {}): Promise<AgentRegistry> {
    assertNotReservedName(createDto?.name);
    if (createDto?.isBuiltin === true || createDto?.isBuiltin === 'true') {
      throw new ForbiddenException('Built-in agents cannot be created via API.');
    }
    return super.create({ ...createDto, isBuiltin: false, requiredInputs: normalizeAgentRequiredInputs(createDto.requiredInputs), configVersion: 1 }, files, solidRequestContext);
  }

  override async createMany(createDtos: any[], solidRequestContext: any = {}): Promise<AgentRegistry[]> {
    createDtos.forEach((dto) => assertNotReservedName(dto?.name));
    if (createDtos.some((dto) => dto?.isBuiltin === true || dto?.isBuiltin === 'true')) {
      throw new ForbiddenException('Built-in agents cannot be created via API.');
    }
    return super.createMany(createDtos.map((dto) => ({ ...dto, isBuiltin: false, requiredInputs: normalizeAgentRequiredInputs(dto.requiredInputs), configVersion: 1 })), solidRequestContext);
  }

  override async update(id: number, updateDto: any, files: Express.Multer.File[] = [], isPartialUpdate = false, solidRequestContext: any = {}, isUpdate = false): Promise<AgentRegistry> {
    const existing = await this.repo.findOne({ where: { id }, relations: { module: true }, withDeleted: true });
    if (!existing) {
      throw new NotFoundException(`Agent ${id} was not found.`);
    }

    // Version fields move only through publish and restore.
    const { configVersion: _ignored, publishedVersionId: _published, ...changes } = updateDto;

    if (existing.isBuiltin) {
      if (changes.name !== undefined && changes.name !== existing.name) {
        throw new BadRequestException(`Cannot rename built-in agent "${existing.name}".`);
      }
      if (changes.systemPrompt !== undefined && changes.systemPrompt !== existing.systemPrompt) {
        throw new BadRequestException(`Cannot modify the system prompt of built-in agent "${existing.name}".`);
      }
      const rawModule = changes.module?.name ?? changes.moduleUserKey ?? changes.module ?? changes.moduleId;
      if (rawModule !== undefined) {
        const existingModuleId = existing.module?.id;
        const existingModuleName = existing.module?.name;
        const isMatch = (existingModuleId != null && (rawModule === existingModuleId || String(rawModule) === String(existingModuleId)))
          || (existingModuleName != null && rawModule === existingModuleName)
          || (existingModuleId == null && (rawModule === null || rawModule === ""));
        if (!isMatch) {
          throw new BadRequestException(`Cannot change the module of built-in agent "${existing.name}".`);
        }
      }
      if (changes.isBuiltin !== undefined && changes.isBuiltin !== true && changes.isBuiltin !== 'true') {
        throw new BadRequestException(`Cannot unset built-in status of agent "${existing.name}".`);
      }
    } else {
      if (changes.name !== undefined && changes.name !== existing.name) {
        assertNotReservedName(changes.name);
      }
      if (changes.isBuiltin === true || changes.isBuiltin === 'true') {
        throw new ForbiddenException(`Cannot mark an ordinary agent as built-in.`);
      }
    }
    if ('requiredInputs' in changes) changes.requiredInputs = normalizeAgentRequiredInputs(changes.requiredInputs);
    const saved = await super.update(id, changes, files, isPartialUpdate, solidRequestContext, isUpdate);
    if ('tagsCommand' in changes) {
      const agent = await this.repo.findOne({ where: { id: saved.id }, relations: { module: true, tags: true } });
      if (agent) {
        await syncEntityTagsToModuleMetadataJson(
          agent.module?.name,
          'agenthubAgents',
          agent.name,
          agent.tags ?? [],
          this.moduleRef.get(ModuleMetadataHelperService, { strict: false }),
          this.logger,
        );
      }
    }
    return this.repo.findOne({ where: { id: saved.id } });
  }

  override async delete(id: number, solidRequestContext: any = {}): Promise<any> {
    const existing = await this.repo.findOne({ where: { id }, withDeleted: true });
    if (existing?.isBuiltin) {
      throw new ForbiddenException(`Built-in agent "${existing.name}" is protected and cannot be deleted.`);
    }
    return super.delete(id, solidRequestContext);
  }

  override async deleteMany(ids: number[], solidRequestContext: any = {}): Promise<any> {
    if (Array.isArray(ids) && ids.length > 0) {
      const builtin = await this.repo.findOne({ where: { id: In(ids), isBuiltin: true }, withDeleted: true });
      if (builtin) {
        throw new ForbiddenException(`Built-in agent "${builtin.name}" is protected and cannot be deleted.`);
      }
    }
    return super.deleteMany(ids, solidRequestContext);
  }

  async updateDeployment(id: number, dto: UpdateAgentDeploymentDto) {
    return this.entityManager.transaction(async (manager) => {
      const repository = manager.getRepository(AgentRegistry);
      const agent = await repository.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!agent) throw new NotFoundException(`Agent ${id} was not found.`);

      const runner = dto.runner === undefined ? agent.runner : dto.runner;
      const minProcesses = dto.minProcesses ?? agent.minProcesses;
      const maxProcesses = dto.maxProcesses === undefined ? agent.maxProcesses : dto.maxProcesses;
      const processCpu = dto.processCpu === undefined ? agent.processCpu : dto.processCpu;
      const processMemory = dto.processMemory === undefined ? agent.processMemory : dto.processMemory;
      if (maxProcesses !== null && minProcesses > maxProcesses) {
        throw new BadRequestException('Minimum processes cannot exceed maximum processes.');
      }
      if (runner === 'docker' || runner === 'ecs') {
        const links = await repository.createQueryBuilder('agent')
          .innerJoin('agent.agentTools', 'link')
          .innerJoin('link.agentToolRegistry', 'tool')
          .select('tool.name', 'name')
          .where('agent.id = :id', { id })
          .getRawMany<{ name: string }>();
        if (links.some(({ name }) => name.startsWith('browser_'))) {
          throw new BadRequestException('Agents with browser tools require the local runner.');
        }
      }
      const deployment = { runner, minProcesses, maxProcesses, processCpu, processMemory };
      const changed = agent.runner !== runner || agent.minProcesses !== minProcesses || agent.maxProcesses !== maxProcesses ||
        agent.processCpu !== processCpu || agent.processMemory !== processMemory;
      if (changed) {
        // save() supplies the before/after entity snapshots used by Chatter audit.
        await repository.save(Object.assign(agent, deployment));
      }
      return repository.findOne({ where: { id } });
    });
  }

  /**
   * Publish the draft: store a snapshot of everything the agent runs on as version N+1 and make it live.
   * The runtime runs the published snapshot, so later edits change only the draft.
   */
  async activate(id: number, dto: ActivateAgentRegistryDto = {}): Promise<AgentRegistry> {
    return this.entityManager.transaction(async (manager) => {
      const agentRepository = manager.getRepository(AgentRegistry);
      const agent = await agentRepository.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!agent) throw new NotFoundException(`Agent ${id} was not found.`);

      const snapshot = await buildAgentConfigSnapshot(manager, id);
      const checksum = agentConfigSnapshotChecksum(snapshot);
      const published = agent.publishedVersionId
        ? await manager.getRepository(AgentConfigVersion).findOne({ where: { id: agent.publishedVersionId } })
        : null;
      if (published?.configChecksum === checksum) {
        if (agent.status === 'active') {
          throw new BadRequestException(`Nothing to publish: the draft matches the published version ${published.versionNumber}.`);
        }
        // Turning a disabled agent back on with an unchanged draft reuses its published version.
        agent.status = 'active';
        return agentRepository.save(agent);
      }
      return this.publishSnapshot(manager, agent, snapshot as unknown as Record<string, any>, checksum, dto);
    });
  }

  /**
   * The On/Off switch. Turning an agent on serves its existing published version again; it never
   * publishes draft edits (use activate for that). Turning it off stops new chats and jobs.
   */
  async setEnabled(id: number, enabled: boolean): Promise<AgentRegistry> {
    return this.entityManager.transaction(async (manager) => {
      const agentRepository = manager.getRepository(AgentRegistry);
      const agent = await agentRepository.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!agent) throw new NotFoundException(`Agent ${id} was not found.`);
      const status = enabled ? 'active' : 'disabled';
      if (agent.status === status) return agent;
      if (enabled && !agent.publishedVersionId) {
        throw new BadRequestException(`Agent "${agent.name}" has no published version yet. Publish it to turn it on.`);
      }
      agent.status = status;
      return agentRepository.save(agent);
    });
  }

  /**
   * Publish an earlier version again as version N+1. History is never rewritten. With resetDraft, the
   * agent row and its links are also set back to that version so the next edit starts from it.
   */
  async restoreVersion(id: number, versionId: number, dto: RestoreAgentConfigVersionDto = {}): Promise<AgentRegistry> {
    return this.entityManager.transaction(async (manager) => {
      const agentRepository = manager.getRepository(AgentRegistry);
      const agent = await agentRepository.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!agent) throw new NotFoundException(`Agent ${id} was not found.`);
      if (agent.isBuiltin) throw new ForbiddenException(`Built-in agent "${agent.name}" is managed by AgentHub and cannot be restored.`);
      const version = await manager.getRepository(AgentConfigVersion).findOne({
        where: { id: versionId, agentRegistry: { id } },
      });
      if (!version) throw new NotFoundException(`Version ${versionId} does not belong to agent ${id}.`);
      if (!version.config) {
        throw new BadRequestException(`Version ${version.versionNumber} was published before AgentHub stored configurations, so it cannot be restored.`);
      }
      const config = version.config;
      const checksum = agentConfigSnapshotChecksum(config);
      const published = agent.publishedVersionId
        ? await manager.getRepository(AgentConfigVersion).findOne({ where: { id: agent.publishedVersionId } })
        : null;
      if (agent.status === 'active' && published?.configChecksum === checksum) {
        throw new BadRequestException(`Version ${version.versionNumber} is the same as the published version ${published.versionNumber}.`);
      }
      if (dto.resetDraft !== false) await this.resetDraftToSnapshot(manager, agent, config);
      const restored = await this.publishSnapshot(manager, agent, config, checksum, {
        name: dto.name || `Restore of v${version.versionNumber}`,
        description: dto.description || `Published again from version ${version.versionNumber}.`,
      });
      return restored;
    });
  }

  /** The starting points offered by the short create dialog, and the module new agents go to (if set). */
  listTemplates() {
    const defaultModule = String(this.settingService.getConfigValue<SolidCoreSetting>('agentHubDefaultModule') ?? '').trim();
    return {
      templates: AGENT_TEMPLATES.map(({ key, title, description, iconName }) => ({ key, title, description, iconName })),
      defaultModule: defaultModule || null,
      // Lets the dialog say up front that a default main model is needed, instead of failing on Create.
      mainModelReady: this.mainModelReady(),
    };
  }

  /** A default main model is set and its provider has an API key: what createFromTemplate needs. */
  private mainModelReady(): boolean {
    const { providers, models } = this.modelProviders();
    const main = models.default;
    return !!main && providers.some((provider) => provider.id === main.providerId && provider.hasKey);
  }

  /**
   * Create a draft agent from a template: the Settings default main model, the creator's roles, the default
   * module, and the template's prompt, tools and skills. Tools and skills are linked by name; any the registry
   * does not have (for example the AgentHub catalog was never seeded) are skipped and reported in `missing`.
   */
  async createFromTemplate(dto: CreateAgentFromTemplateDto, solidRequestContext: any = {}) {
    const template = AGENT_TEMPLATES.find((item) => item.key === dto.templateKey);
    if (!template) throw new BadRequestException(`Unknown agent template "${dto.templateKey}".`);
    const title = dto.title.trim();
    if (!title) throw new BadRequestException('Give the agent a name.');

    const main = this.modelProviders().models.default;
    if (!main || !this.mainModelReady()) {
      throw new BadRequestException('Choose a default main model, from a provider with an API key, under Agent, Settings, AI providers, before creating an agent.');
    }

    const moduleRepository = this.entityManager.getRepository(ModuleMetadata);
    const defaultModule = String(this.settingService.getConfigValue<SolidCoreSetting>('agentHubDefaultModule') ?? '').trim();
    const module = dto.moduleId
      ? await moduleRepository.findOne({ where: { id: dto.moduleId } })
      : defaultModule ? await moduleRepository.findOne({ where: { name: defaultModule } }) : null;
    if (!module) {
      throw new BadRequestException(dto.moduleId || !defaultModule
        ? 'Choose the module this agent belongs to.'
        : `The AgentHub Default Module setting names "${defaultModule}", which does not exist. Choose a module or fix the setting.`);
    }

    const database = String(this.entityManager.connection?.options?.type ?? '');
    const wanted = (links: AgentTemplateLink[]) => links.filter((link) => !link.database || link.database === database).map((link) => link.name);
    const toolNames = wanted(template.tools);
    const skillNames = wanted(template.skills);
    const tools = toolNames.length ? await this.entityManager.getRepository(AgentToolRegistry).find({ where: { name: In(toolNames) } }) : [];
    const skills = skillNames.length ? await this.entityManager.getRepository(AgentSkillRegistry).find({ where: { name: In(skillNames) } }) : [];
    const missing = [
      ...toolNames.filter((name) => !tools.some((tool) => tool.name === name)).map((name) => ({ kind: 'tool', name })),
      ...skillNames.filter((name) => !skills.some((skill) => skill.name === name)).map((name) => ({ kind: 'skill', name })),
    ];

    const roleNames = this.moduleRef.get(RequestContextService, { strict: false })?.getActiveUser()?.roles ?? [];
    const roles = roleNames.length
      ? await this.entityManager.getRepository(RoleMetadata).find({ where: { name: In(roleNames) } })
      : [];

    const agent = await this.saveDraft(null, {
      agent: {
        name: await this.availableAgentName(agentNameFromTitle(title)),
        title,
        description: dto.description?.trim() || template.description,
        iconName: template.iconName,
        systemPrompt: template.systemPrompt,
        requiredInputs: '[]',
        reasoningModelKey: `${main.providerId}:${main.model}`,
        fastModelKey: null,
        // Required fields: the generic save validates them and does not fill entity defaults, so send the
        // same defaults the full editor starts with (and the metadata declares).
        stepLimit: 100,
        turnStepLimit: 20,
        costLimit: 3,
        moduleId: module.id,
      },
      links: {
        tools: tools.map((tool) => ({ id: tool.id, requiresApproval: false })),
        skills: skills.map((skill) => ({ id: skill.id, alwaysInclude: true })),
        roles: roles.map((role) => role.id),
        secrets: [],
      },
    } as SaveAgentDraftDto, solidRequestContext);
    return { agent, missing };
  }

  /** `base`, or `base-2`, `base-3`... : the first name no agent (deleted ones included) or built-in uses. */
  private async availableAgentName(base: string): Promise<string> {
    for (let suffix = 1; suffix < 1000; suffix++) {
      const candidate = suffix === 1 ? base : `${base}-${suffix}`;
      if (RESERVED_AGENT_NAMES.has(candidate)) continue;
      const taken = await this.repo.findOne({ where: { name: candidate }, withDeleted: true });
      if (!taken) return candidate;
    }
    throw new BadRequestException(`Too many agents are named "${base}". Choose another name.`);
  }

  /**
   * AI providers and default models for the agent model picker. Reads the encrypted AI settings on the
   * server and returns only provider ids, types and whether each has an API key, so the editor no longer
   * needs the settings:view_encrypted permission. Key values never leave the server.
   */
  modelProviders() {
    const raw = this.settingService.getConfigValue<SolidCoreSetting>('solidXGenAiCodeBuilderConfig') as unknown;
    let config: any = {};
    try {
      config = (typeof raw === 'string' ? JSON.parse(raw) : raw) ?? {};
    } catch {
      config = {};
    }
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);
    const providers = Object.entries(config?.providers ?? {})
      .filter(([, entry]) => !!entry && typeof entry === 'object')
      .map(([id, entry]: [string, any]) => ({
        id,
        type: text(entry.type),
        region: text(entry.region),
        hasKey: !!text(entry.apiKey),
      }));
    const model = (value: any) => (text(value?.providerId) && text(value?.model)
      ? { providerId: String(value.providerId), model: String(value.model) } : null);
    return {
      providers,
      models: { default: model(config?.models?.default ?? config?.models?.main), fast: model(config?.models?.fast) },
    };
  }

  /** Whether the draft differs from what is live; used by the editor to show "Unpublished changes". */
  async publishState(id: number) {
    const agent = await this.repo.findOne({ where: { id } });
    if (!agent) throw new NotFoundException(`Agent ${id} was not found.`);
    const published = agent.publishedVersionId
      ? await this.entityManager.getRepository(AgentConfigVersion).findOne({ where: { id: agent.publishedVersionId } })
      : null;
    const draftChecksum = agentConfigSnapshotChecksum(await buildAgentConfigSnapshot(this.entityManager, id));
    return {
      status: agent.status,
      publishedVersionId: published?.id ?? null,
      publishedVersionNumber: published?.versionNumber ?? null,
      publishedAt: published?.createdAt ?? null,
      hasUnpublishedChanges: !published || published.configChecksum !== draftChecksum,
    };
  }

  private async publishSnapshot(
    manager: EntityManager, agent: AgentRegistry, config: Record<string, any>, checksum: string, dto: ActivateAgentRegistryDto,
  ): Promise<AgentRegistry> {
    const versionRepository = manager.getRepository(AgentConfigVersion);
    const latestVersion = await versionRepository.findOne({
      where: { agentRegistry: { id: agent.id } },
      order: { versionNumber: 'DESC' },
    });
    const currentVersion = Math.max(Number(agent.configVersion ?? 1), Number(latestVersion?.versionNumber ?? 0));
    const versionNumber = latestVersion ? currentVersion + 1 : currentVersion;

    const version = await versionRepository.save(versionRepository.create({
      agentRegistry: agent,
      versionNumber,
      name: buildAgentConfigVersionName(dto.name, versionNumber),
      description: dto.description?.trim() || null,
      config,
      configChecksum: checksum,
    }));

    agent.configVersion = versionNumber;
    agent.publishedVersionId = version.id;
    agent.status = 'active';
    return manager.getRepository(AgentRegistry).save(agent);
  }

  /** Set the agent row and its tool, skill and secret links back to a snapshot. Roles are live and kept. */
  private async resetDraftToSnapshot(manager: EntityManager, agent: AgentRegistry, config: Record<string, any>) {
    const a = config.agent ?? {};
    const main = config.models?.main ?? {};
    const fast = config.models?.fast ?? {};
    const limits = config.limits ?? {};
    Object.assign(agent, {
      title: a.title ?? agent.title,
      description: a.description ?? null,
      iconName: a.iconName ?? null,
      // Built-in agents are refused above, so the system prompt and name rules don't apply here.
      systemPrompt: a.systemPrompt ?? agent.systemPrompt,
      requiredInputs: normalizeAgentRequiredInputs(a.requiredInputs ?? []),
      webhookUrl: a.webhookUrl ?? null,
      reasoningModelKey: main.key ?? agent.reasoningModelKey,
      temperatureReasoningModel: main.temperature ?? null,
      topPReasoningModel: main.topP ?? null,
      reasoningEffortReasoningModel: main.reasoningEffort ?? null,
      fastModelKey: fast.key ?? null,
      temperatureFastModel: fast.temperature ?? null,
      topPFastModel: fast.topP ?? null,
      reasoningEffortFastModel: fast.reasoningEffort ?? null,
      stepLimit: limits.stepLimit ?? agent.stepLimit,
      turnStepLimit: limits.turnStepLimit ?? agent.turnStepLimit,
      costLimit: limits.costLimit ?? agent.costLimit,
    });
    await manager.getRepository(AgentRegistry).save(agent);

    await this.syncLinkRows(manager, agent.id, AgentTool, 'agentToolRegistry',
      (config.tools ?? []).map((tool: any) => ({ id: tool.registryId, fields: { requiresApproval: Boolean(tool.requiresApproval) } })),
      AgentToolRegistry, true);
    await this.syncLinkRows(manager, agent.id, AgentSkill, 'agentSkillRegistry',
      (config.skills ?? []).map((skill: any) => ({ id: skill.registryId, fields: { alwaysInclude: Boolean(skill.alwaysInclude) } })),
      AgentSkillRegistry, true);
    await this.syncLinkRows(manager, agent.id, AgentSecret, 'secret',
      (config.secrets ?? []).map((secret: any) => ({ id: secret.secretId, fields: { envVarName: secret.envVarName ?? null } })),
      Secret, true);
  }

  /**
   * Make an agent's links to one catalog match `wanted`: keep matching rows and update their flags,
   * soft-delete the rest, and add missing ones whose catalog row still exists. Uses the given
   * transaction's repositories, so audit and computed-key subscribers still run.
   */
  private async syncLinkRows(
    manager: EntityManager, agentId: number, entity: any, catalogKey: string,
    wanted: Array<{ id: number; fields: Record<string, any> }>, catalogEntity: any, skipMissing = false,
  ): Promise<void> {
    const repo = manager.getRepository<any>(entity);
    // Each link has a computed unique key built from fields of the agent and the linked record (for example
    // "<agent name>:<role name>" or "<agent id>:<tool id>"). The key is recomputed on every save from the
    // relations on the row, so both must be full loaded records, never bare { id } references: with those the
    // key comes out empty or partial and two links collide on the unique index.
    const agent = await manager.getRepository(AgentRegistry).findOne({ where: { id: agentId } });
    if (!agent) throw new NotFoundException(`Agent ${agentId} was not found.`);
    // Removed links are soft-deleted and keep their unique key, so adding the same record back must restore
    // the old row; inserting a new one would hit the unique index.
    const allLinks = await repo.find({
      where: { agentRegistry: { id: agentId } }, relations: { agentRegistry: true, [catalogKey]: true }, withDeleted: true,
    });
    const links = allLinks.filter((link: any) => !link.deletedAt);
    const removed = new Map<number, any>();
    for (const link of allLinks) {
      const catalogId = link[catalogKey]?.id;
      if (link.deletedAt && catalogId && !removed.has(catalogId)) removed.set(catalogId, link);
    }
    const wantedById = new Map(wanted.map((item) => [Number(item.id), item.fields]));
    const seen = new Set<number>();
    for (const link of links) {
      const catalogId = link[catalogKey]?.id;
      if (catalogId && wantedById.has(catalogId) && !seen.has(catalogId)) {
        seen.add(catalogId);
        const fields = wantedById.get(catalogId)!;
        if (Object.entries(fields).some(([key, value]) => link[key] !== value)) {
          await repo.save(Object.assign(link, fields));
        }
      } else {
        await repo.softRemove(link);
      }
    }
    for (const [catalogId, fields] of wantedById) {
      if (seen.has(catalogId)) continue;
      const catalog = await manager.getRepository(catalogEntity).findOne({ where: { id: catalogId } });
      if (!catalog) {
        if (skipMissing) continue;
        throw new BadRequestException(`Linked record ${catalogId} no longer exists. Refresh and try again.`);
      }
      const previous = removed.get(catalogId);
      if (previous) {
        await repo.recover(previous);
        await repo.save(Object.assign(previous, { agentRegistry: agent, [catalogKey]: catalog, deletedTracker: 'not-deleted' }, fields));
      } else {
        await repo.save(repo.create({ agentRegistry: agent, [catalogKey]: catalog, ...fields }));
      }
    }
  }

  /** Validate a links payload before anything is written. */
  private parseLinks(dto: UpdateAgentLinksDto = {}): ParsedAgentLinks {
    const ids = (values: unknown) => (Array.isArray(values) ? values : []);
    const parsed: ParsedAgentLinks = {
      skills: ids(dto.skills).map((item: any) => ({ id: Number(item?.id), fields: { alwaysInclude: item?.alwaysInclude !== false } })),
      tools: ids(dto.tools).map((item: any) => ({ id: Number(item?.id), fields: { requiresApproval: item?.requiresApproval === true } })),
      roles: ids(dto.roles).map((roleId: any) => ({ id: Number(roleId), fields: {} })),
      secrets: ids(dto.secrets).map((item: any) => ({ id: Number(item?.id), fields: { envVarName: String(item?.envVarName ?? '').trim() } })),
    };
    for (const list of Object.values(parsed)) {
      if (list.some((item) => !Number.isSafeInteger(item.id) || item.id <= 0)) throw new BadRequestException('Each link needs a valid record id.');
      if (new Set(list.map((item) => item.id)).size !== list.length) throw new BadRequestException('A record is linked more than once.');
    }
    const reserved = new Set(['APP_ENCRYPTION_KEY', 'DATABASE_URL', 'AGENT_HUB_MANAGER_INTERNAL_TOKEN', 'AGENT_HUB_BRIDGE_PROCESS_KEY']);
    const envNames = parsed.secrets.map((item) => item.fields.envVarName);
    if (envNames.some((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || reserved.has(name)) || new Set(envNames).size !== envNames.length) {
      throw new BadRequestException('Each linked secret needs a valid, unique environment variable name.');
    }
    return parsed;
  }

  /** Write parsed links inside the caller's transaction. */
  private async applyLinks(manager: EntityManager, id: number, links: ParsedAgentLinks): Promise<void> {
    const agent = await manager.getRepository(AgentRegistry).findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
    if (!agent) throw new NotFoundException(`Agent ${id} was not found.`);
    if (agent.isBuiltin) {
      // Built-in agents keep their seeded skills and tools; only tool approval, roles and secrets change.
      const current = async (entity: any, key: string) => (await manager.getRepository<any>(entity)
        .find({ where: { agentRegistry: { id } }, relations: { [key]: true } }))
        .map((link) => [link[key]?.id, link.alwaysInclude] as const);
      const skillLinks = await current(AgentSkill, 'agentSkillRegistry');
      const toolIds = (await current(AgentTool, 'agentToolRegistry')).map(([toolId]) => toolId).sort();
      const sameSkills = skillLinks.length === links.skills.length && links.skills.every((item) =>
        skillLinks.some(([skillId, always]) => skillId === item.id && Boolean(always) === item.fields.alwaysInclude));
      const sameTools = JSON.stringify(toolIds) === JSON.stringify(links.tools.map((item) => item.id).sort());
      if (!sameSkills || !sameTools) {
        throw new ForbiddenException(`Built-in agent "${agent.name}" is read-only and its skills and tools cannot be changed.`);
      }
    }
    await this.syncLinkRows(manager, id, AgentSkill, 'agentSkillRegistry', links.skills, AgentSkillRegistry);
    await this.syncLinkRows(manager, id, AgentTool, 'agentToolRegistry', links.tools, AgentToolRegistry);
    await this.syncLinkRows(manager, id, AgentRole, 'roleMetadata', links.roles, RoleMetadata);
    await this.syncLinkRows(manager, id, AgentSecret, 'secret', links.secrets, Secret);
  }

  /**
   * Replace all of an agent's skill, tool, role and secret links in one transaction, so a failure
   * leaves none of them half-written.
   */
  async replaceLinks(id: number, dto: UpdateAgentLinksDto): Promise<AgentRegistry> {
    const links = this.parseLinks(dto);
    return this.entityManager.transaction(async (manager) => {
      await this.applyLinks(manager, id, links);
      return manager.getRepository(AgentRegistry).findOne({ where: { id } });
    });
  }

  /**
   * Save the whole draft, the agent's own fields and every link, in one transaction: if any part fails
   * nothing is written. With no id, the agent is created. Replaces the editor's save-then-links requests.
   */
  async saveDraft(id: number | null, dto: SaveAgentDraftDto, solidRequestContext: any = {}): Promise<AgentRegistry> {
    const links = this.parseLinks(dto.links ?? {});
    // Status moves only through publish (activate) and the On/Off switch (setEnabled). A draft save
    // never changes it, so saving edits to a live agent keeps it live; a new agent always starts as a draft.
    const { status: _status, configVersion: _version, publishedVersionId: _published, ...agent } = dto.agent ?? {};
    return this.entityManager.transaction(async (manager) => {
      const bound = this.boundTo(manager);
      let saved: AgentRegistry;
      if (id) {
        // The generic save checks required fields, and status is one, so send the stored status back
        // unchanged. The row lock stops this from undoing an On/Off switch made at the same moment.
        const current = await manager.getRepository(AgentRegistry).findOne({
          where: { id }, select: { id: true, status: true }, lock: { mode: 'pessimistic_write' },
        });
        if (!current) throw new NotFoundException(`Agent ${id} not found.`);
        saved = await bound.update(id, { ...agent, status: current.status }, [], false, solidRequestContext);
      } else {
        saved = await bound.create({ ...agent, status: 'draft' }, [], solidRequestContext);
      }
      await bound.applyLinks(manager, saved.id, links);
      return manager.getRepository(AgentRegistry).findOne({ where: { id: saved.id } });
    });
  }

  /**
   * This service with its entity manager and repository bound to a transaction, so the generic CRUD
   * save (field handling, tags, audit subscribers) runs inside it. The repository keeps its own methods
   * (for example AgentRegistryRepository.merge) because it is the same object with a different manager.
   */
  private boundTo(manager: EntityManager): this {
    const repo = Object.create(this.repo);
    repo.manager = manager;
    repo.queryRunner = manager.queryRunner;
    const bound = Object.create(this);
    bound.entityManager = manager;
    bound.repo = repo;
    return bound;
  }

  /**
   * One-off backfill for agents that were live before snapshots existed. Under the old rules an active
   * agent had not changed since it was activated (every edit moved it to draft), so its current state is
   * exactly its live version: store the snapshot on that version instead of publishing a new one, which
   * would restart its workers.
   */
  private async backfillPublishedSnapshots(): Promise<void> {
    const agents = await this.entityManager.getRepository(AgentRegistry).find({
      where: { status: 'active', publishedVersionId: IsNull() }, select: { id: true },
    });
    for (const { id } of agents) {
      try {
        await this.entityManager.transaction(async (manager) => {
          const agentRepository = manager.getRepository(AgentRegistry);
          const versionRepository = manager.getRepository(AgentConfigVersion);
          const agent = await agentRepository.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
          if (!agent || agent.status !== 'active' || agent.publishedVersionId) return;
          const snapshot = await buildAgentConfigSnapshot(manager, id);
          const checksum = agentConfigSnapshotChecksum(snapshot);
          const versionNumber = Number(agent.configVersion ?? 1);
          let version = await versionRepository.findOne({ where: { agentRegistry: { id }, versionNumber } });
          if (version && !version.config) {
            await versionRepository.update({ id: version.id }, { config: snapshot as any, configChecksum: checksum });
          } else if (!version) {
            version = await versionRepository.save(versionRepository.create({
              agentRegistry: agent, versionNumber,
              name: buildAgentConfigVersionName('Live configuration', versionNumber),
              description: 'Stored automatically when AgentHub started keeping published configurations.',
              config: snapshot as any, configChecksum: checksum,
            }));
          } else {
            return; // A version with a config already exists for this number; leave it for a manual publish.
          }
          // Bypass save() so the backfill doesn't add an audit entry to every agent.
          await agentRepository.update({ id }, { publishedVersionId: version.id });
        });
      } catch (err: any) {
        this.logger.warn(`Could not store the published configuration of agent ${id}: ${err?.message ?? err}`);
      }
    }
  }
}
