import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ModuleRef  } from "@nestjs/core";
import { EntityManager, In } from 'typeorm';
import { CRUDService } from './crud.service';
import { AgentRegistry } from '../entities/agent-registry.entity';
import { AgentRegistryRepository } from '../repository/agent-registry.repository';
import { AgentConfigVersion } from '../entities/agent-config-version.entity';
import { ActivateAgentRegistryDto } from '../dtos/activate-agent-registry.dto';
import { CreateAgentRegistryDto } from '../dtos/create-agent-registry.dto';
import { UpdateAgentDeploymentDto } from '../dtos/update-agent-deployment.dto';
import { markActiveAgentsDraft } from './agent-config-version.service';
import { buildAgentConfigVersionName } from '../helpers/agent-config-version-name';
import { assertConnectionInputs, normalizeAgentRequiredInputs } from '../helpers/agent-required-inputs';
import { ModuleMetadataHelperService } from '../helpers/module-metadata-helper.service';
import { syncEntityTagsToModuleMetadataJson } from '../subscribers/agenthub-metadata-sync.util';
import { SOLID_CORE_MODULE_NAME } from '../constants';

// Keep the legacy name reserved while the runtime supports migrating it to Ozzy.
const RESERVED_AGENT_NAMES = new Set(['ozzy', 'testhub', 'solidx-native']);

function assertNotReservedName(name: any): void {
  if (typeof name === 'string' && RESERVED_AGENT_NAMES.has(name.trim().toLowerCase())) {
    throw new BadRequestException(`"${name}" is a reserved built-in agent name.`);
  }
}

const PROPOSED_AGENT_STATUS = 'proposed';
const PROPOSED_AGENT_DEFAULT_NAME = 'proposed-agent';
const PROPOSED_AGENT_DEFAULT_TITLE = 'Untitled agent';
const PROPOSED_AGENT_DEFAULT_SYSTEM_PROMPT = 'You are a helpful assistant. Describe what this agent should do to refine this prompt.';

function slugifyAgentName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/g, '');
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
  }

  /** Unchanged inputs are not checked again, so a tool group edited later does not block saving the agent's other fields. */
  private async checkedInputs(value: unknown, saved?: unknown): Promise<string> {
    const inputs = normalizeAgentRequiredInputs(value);
    if (inputs !== saved) await assertConnectionInputs(this.entityManager, inputs);
    return inputs;
  }

  override async create(createDto: any, files: Express.Multer.File[] = [], solidRequestContext: any = {}): Promise<AgentRegistry> {
    assertNotReservedName(createDto?.name);
    if (createDto?.isBuiltin === true || createDto?.isBuiltin === 'true') {
      throw new ForbiddenException('Built-in agents cannot be created via API.');
    }
    const requiredInputs = await this.checkedInputs(createDto.requiredInputs);
    return super.create({ ...createDto, fastModelKey: createDto.fastModelKey ?? "", isBuiltin: false, requiredInputs, configVersion: 1 }, files, solidRequestContext);
  }

  override async createMany(createDtos: any[], solidRequestContext: any = {}): Promise<AgentRegistry[]> {
    createDtos.forEach((dto) => assertNotReservedName(dto?.name));
    if (createDtos.some((dto) => dto?.isBuiltin === true || dto?.isBuiltin === 'true')) {
      throw new ForbiddenException('Built-in agents cannot be created via API.');
    }
    const dtos = [];
    for (const dto of createDtos) dtos.push({ ...dto, isBuiltin: false, requiredInputs: await this.checkedInputs(dto.requiredInputs), configVersion: 1 });
    return super.createMany(dtos, solidRequestContext);
  }

  override async update(id: number, updateDto: any, files: Express.Multer.File[] = [], isPartialUpdate = false, solidRequestContext: any = {}, isUpdate = false): Promise<AgentRegistry> {
    const existing = await this.repo.findOne({ where: { id }, relations: { module: true }, withDeleted: true });
    if (!existing) {
      throw new NotFoundException(`Agent ${id} was not found.`);
    }

    const { configVersion: _ignored, ...changes } = updateDto;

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
    if ('requiredInputs' in changes) changes.requiredInputs = await this.checkedInputs(changes.requiredInputs, existing.requiredInputs);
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
    await markActiveAgentsDraft(this.entityManager, [saved.id]);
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

  /** Creates a `proposed` agent in solid-core with the AI settings' default models, for Ozzy's create flow. */
  async propose(dto: Partial<CreateAgentRegistryDto> = {}, solidRequestContext: any = {}, agentSessionId?: string): Promise<AgentRegistry> {
    const { reasoningModelKey, fastModelKey } = this.getDefaultModelKeys();
    const title = dto.title?.trim() || PROPOSED_AGENT_DEFAULT_TITLE;
    const name = await this.uniqueProposedAgentName(dto.name?.trim() || dto.title?.trim() || '');
    return this.create({
      name,
      title,
      ...(dto.description?.trim() && { description: dto.description.trim() }),
      ...(dto.iconName?.trim() && { iconName: dto.iconName.trim() }),
      systemPrompt: dto.systemPrompt?.trim() || PROPOSED_AGENT_DEFAULT_SYSTEM_PROMPT,
      requiredInputs: '[]',
      reasoningModelKey,
      fastModelKey,
      status: PROPOSED_AGENT_STATUS,
      ...(agentSessionId?.trim() && { proposalSessionId: agentSessionId.trim() }),
      stepLimit: 100,
      turnStepLimit: 20,
      costLimit: 3,
      moduleUserKey: dto.moduleUserKey?.trim() || SOLID_CORE_MODULE_NAME,
    }, [], solidRequestContext);
  }

  /** Reads the reasoning (`models.default`, falling back to `models.main`) and fast models from the AI settings, as the agent editor does. */
  private getDefaultModelKeys(): { reasoningModelKey: string; fastModelKey: string } {
    const raw = this.settingService.getConfigValue<any>('solidXGenAiCodeBuilderConfig');
    let config: any = {};
    try {
      config = (typeof raw === 'string' ? JSON.parse(raw) : raw) ?? {};
    } catch {
      config = {};
    }
    const providers = config.providers ?? {};
    const modelKey = (entry: any): string | null => {
      const providerId = typeof entry?.providerId === 'string' ? entry.providerId.trim() : '';
      const model = typeof entry?.model === 'string' ? entry.model.trim() : '';
      const apiKey = providers[providerId]?.apiKey;
      if (!providerId || !model || typeof apiKey !== 'string' || !apiKey.trim()) return null;
      return `${providerId}:${model}`;
    };
    const reasoningModelKey = modelKey(config.models?.default ?? config.models?.main);
    const fastModelKey = modelKey(config.models?.fast);
    if (!reasoningModelKey || !fastModelKey) {
      throw new BadRequestException('AI settings must define a reasoning model and a fast model, each with a configured provider, before an agent can be proposed.');
    }
    return { reasoningModelKey, fastModelKey };
  }

  private async uniqueProposedAgentName(source: string): Promise<string> {
    let base = slugifyAgentName(source) || PROPOSED_AGENT_DEFAULT_NAME;
    if (RESERVED_AGENT_NAMES.has(base)) base = `${base}-agent`;
    // Not this.repo: it hides other users' proposed agents, whose names are taken all the same.
    const agents = this.entityManager.getRepository(AgentRegistry);
    const isTaken = async (name: string) => !!(await agents.findOne({ where: { name }, withDeleted: true }));
    if (!(await isTaken(base))) return base;
    for (let suffix = 2; suffix <= 50; suffix++) {
      const candidate = `${base}-${suffix}`;
      if (!(await isTaken(candidate))) return candidate;
    }
    return `${base}-${Math.random().toString(36).slice(2, 8)}`;
  }

  async updateDeployment(id: number, dto: UpdateAgentDeploymentDto) {
    // The transaction below reads without access rules, so check access here.
    if (!(await this.repo.findOne({ where: { id } }))) throw new NotFoundException(`Agent ${id} was not found.`);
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
        await markActiveAgentsDraft(manager, [id]);
      }
      return repository.findOne({ where: { id } });
    });
  }

  async activate(id: number, dto: ActivateAgentRegistryDto = {}): Promise<AgentRegistry> {
    return this.entityManager.transaction(async (manager) => {
      const agentRepository = manager.getRepository(AgentRegistry);
      const versionRepository = manager.getRepository(AgentConfigVersion);
      const agent = await agentRepository.findOne({ where: { id } });
      if (!agent) throw new NotFoundException(`Agent ${id} was not found.`);
      if (agent.status === PROPOSED_AGENT_STATUS) {
        throw new BadRequestException('Create the agent as a draft before activating it.');
      }

      const latestVersion = await versionRepository.findOne({
        where: { agentRegistry: { id } },
        order: { versionNumber: 'DESC' },
      });
      const currentVersion = Math.max(Number(agent.configVersion ?? 1), Number(latestVersion?.versionNumber ?? 0));
      const versionNumber = latestVersion ? currentVersion + 1 : currentVersion;

      await versionRepository.save(versionRepository.create({
        agentRegistry: agent,
        versionNumber,
        name: buildAgentConfigVersionName(dto.name, versionNumber),
        description: dto.description?.trim() || null,
      }));

      agent.configVersion = versionNumber;
      agent.status = 'active';
      return agentRepository.save(agent);
    });
  }
}
