import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ModuleRef  } from "@nestjs/core";
import { EntityManager, In } from 'typeorm';
import { CRUDService } from './crud.service';
import { AgentRegistry } from '../entities/agent-registry.entity';
import { AgentRegistryRepository } from '../repository/agent-registry.repository';
import { AgentConfigVersion } from '../entities/agent-config-version.entity';
import { ActivateAgentRegistryDto } from '../dtos/activate-agent-registry.dto';
import { UpdateAgentDeploymentDto } from '../dtos/update-agent-deployment.dto';
import { markActiveAgentsDraft } from './agent-config-version.service';
import { buildAgentConfigVersionName } from '../helpers/agent-config-version-name';
import { normalizeAgentRequiredInputs } from '../helpers/agent-required-inputs';
import { ModuleMetadataHelperService } from '../helpers/module-metadata-helper.service';
import { syncEntityTagsToModuleMetadataJson } from '../subscribers/agenthub-metadata-sync.util';
import { assertNotReservedSystemAgentName, normalizeAgentHubName } from '../helpers/agenthub-reserved-names';

const SYSTEM_AGENT_EDITABLE_FIELDS = new Set([
  'reasoningModelKey',
  'fastModelKey',
  'temperatureReasoningModel',
  'topPReasoningModel',
  'reasoningEffortReasoningModel',
  'temperatureFastModel',
  'topPFastModel',
  'reasoningEffortFastModel',
  'webhookUrl',
  'status',
]);

const SYSTEM_AGENT_LOCKED_TEXT_FIELDS = ['name', 'title', 'description', 'iconName', 'systemPrompt'] as const;
const SYSTEM_AGENT_LOCKED_NUMBER_FIELDS = ['stepLimit', 'turnStepLimit', 'costLimit'] as const;
const SYSTEM_AGENT_LOCKED_NULLABLE_NUMBER_FIELDS = ['maxProcesses', 'processCpu', 'processMemory'] as const;
const SYSTEM_AGENT_VALIDATED_KEYS = new Set<string>([
  'id',
  'isSystem',
  'requiredInputs',
  'runner',
  'minProcesses',
  'moduleId',
  'moduleUserKey',
  'module',
  'tags',
  'tagsIds',
  'tagsCommand',
  ...SYSTEM_AGENT_EDITABLE_FIELDS,
  ...SYSTEM_AGENT_LOCKED_TEXT_FIELDS,
  ...SYSTEM_AGENT_LOCKED_NUMBER_FIELDS,
  ...SYSTEM_AGENT_LOCKED_NULLABLE_NUMBER_FIELDS,
]);

const toNullableNumber = (value: unknown): number | null => (value === null || value === undefined || value === '' ? null : Number(value));

export function pickEditableSystemAgentUpdates(existing: AgentRegistry, changes: Record<string, any>): Record<string, any> {
  const lockedFields: string[] = [];

  if ('id' in changes && changes.id !== undefined && Number(changes.id) !== Number(existing.id)) {
    lockedFields.push('id');
  }
  if ('isSystem' in changes && changes.isSystem !== undefined && changes.isSystem !== true && changes.isSystem !== 'true') {
    lockedFields.push('isSystem');
  }
  for (const key of SYSTEM_AGENT_LOCKED_TEXT_FIELDS) {
    if (key in changes && changes[key] !== undefined && (changes[key] ?? '') !== ((existing as any)[key] ?? '')) {
      lockedFields.push(key);
    }
  }
  if ('requiredInputs' in changes && changes.requiredInputs !== undefined) {
    if (normalizeAgentRequiredInputs(changes.requiredInputs) !== normalizeAgentRequiredInputs(existing.requiredInputs)) {
      lockedFields.push('requiredInputs');
    }
  }
  for (const key of SYSTEM_AGENT_LOCKED_NUMBER_FIELDS) {
    if (key in changes && changes[key] !== undefined && Number(changes[key]) !== Number((existing as any)[key])) {
      lockedFields.push(key);
    }
  }
  if ('runner' in changes && changes.runner !== undefined && (changes.runner || null) !== (existing.runner || null)) {
    lockedFields.push('runner');
  }
  if ('minProcesses' in changes && changes.minProcesses !== undefined && Number(changes.minProcesses ?? 0) !== Number(existing.minProcesses ?? 0)) {
    lockedFields.push('minProcesses');
  }
  for (const key of SYSTEM_AGENT_LOCKED_NULLABLE_NUMBER_FIELDS) {
    if (key in changes && changes[key] !== undefined && toNullableNumber(changes[key]) !== toNullableNumber((existing as any)[key])) {
      lockedFields.push(key);
    }
  }
  if ('moduleId' in changes && changes.moduleId !== undefined && Number(changes.moduleId) !== Number(existing.module?.id)) {
    lockedFields.push('module');
  }
  if ('moduleUserKey' in changes && changes.moduleUserKey !== undefined && String(changes.moduleUserKey) !== String(existing.module?.name ?? '')) {
    lockedFields.push('module');
  }
  if ('module' in changes && changes.module !== undefined) {
    const incomingModuleId = typeof changes.module === 'object' ? Number(changes.module?.id) : Number(changes.module);
    if (incomingModuleId !== Number(existing.module?.id)) {
      lockedFields.push('module');
    }
  }

  const existingTagIds = [...new Set((existing.tags ?? []).map((tag) => Number(tag.id)).filter(Number.isInteger))].sort((a, b) => a - b);
  const matchesTagIds = (values: unknown[]) => {
    const incoming = [...new Set(values.map(Number).filter(Number.isInteger))].sort((a, b) => a - b);
    return incoming.length === existingTagIds.length && incoming.every((id, index) => id === existingTagIds[index]);
  };
  if ('tagsIds' in changes && changes.tagsIds !== undefined && (!Array.isArray(changes.tagsIds) || !matchesTagIds(changes.tagsIds))) {
    lockedFields.push('tags');
  }
  if ('tags' in changes && changes.tags !== undefined && (
    !Array.isArray(changes.tags) || !matchesTagIds(changes.tags.map((tag: any) => typeof tag === 'object' ? tag?.id : tag))
  )) {
    lockedFields.push('tags');
  }
  if ('tagsCommand' in changes && changes.tagsCommand !== undefined) {
    const validClear = changes.tagsCommand === 'clear' && existingTagIds.length === 0 && (!Array.isArray(changes.tagsIds) || changes.tagsIds.length === 0);
    const validSet = changes.tagsCommand === 'set' && (
      (Array.isArray(changes.tagsIds) && matchesTagIds(changes.tagsIds)) ||
      (Array.isArray(changes.tags) && matchesTagIds(changes.tags.map((tag: any) => typeof tag === 'object' ? tag?.id : tag)))
    );
    if (!validClear && !validSet) {
      lockedFields.push('tags');
    }
  }

  for (const key of Object.keys(changes)) {
    if (!SYSTEM_AGENT_VALIDATED_KEYS.has(key) && changes[key] !== undefined) {
      lockedFields.push(key);
    }
  }

  if (lockedFields.length) {
    throw new BadRequestException(
      `System agent "${existing.name}" fields cannot be modified: ${[...new Set(lockedFields)].join(', ')}.`,
    );
  }

  return Object.fromEntries(
    Object.entries(changes).filter(([key, value]) => SYSTEM_AGENT_EDITABLE_FIELDS.has(key) && value !== undefined),
  );
}

@Injectable()
export class AgentRegistryService extends CRUDService<AgentRegistry>{
  private readonly logger = new Logger(AgentRegistryService.name);
  constructor(
    @InjectEntityManager("default")
    readonly entityManager: EntityManager,
    readonly repo: AgentRegistryRepository,
    readonly moduleRef: ModuleRef,
      
 ) {
   super(entityManager, repo, 'agentRegistry', 'agent-hub', moduleRef);
 }

  private prepareCreateDto(createDto: any) {
    if (createDto?.isSystem === true || createDto?.isSystem === 'true') {
      throw new BadRequestException('System agents cannot be created through this endpoint.');
    }
    assertNotReservedSystemAgentName(createDto?.name);
    return {
      ...createDto,
      isSystem: false,
      requiredInputs: normalizeAgentRequiredInputs(createDto?.requiredInputs),
      configVersion: 1,
    };
  }

  private async assertNotSystemAgents(ids: number[]): Promise<void> {
    const validIds = [...new Set((ids ?? []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
    if (!validIds.length) return;
    const locked = await this.repo.find({
      where: { id: In(validIds), isSystem: true },
      select: { id: true, name: true },
    });
    if (locked.length) {
      throw new BadRequestException(`System agents cannot be deleted: ${locked.map((agent) => agent.name).join(', ')}.`);
    }
  }

  override async create(createDto: any, files: Express.Multer.File[] = [], solidRequestContext: any = {}): Promise<AgentRegistry> {
    return super.create(this.prepareCreateDto(createDto), files, solidRequestContext);
  }

  override async createMany(createDtos: any[], solidRequestContext: any = {}): Promise<AgentRegistry[]> {
    return super.createMany((createDtos ?? []).map((dto) => this.prepareCreateDto(dto)), solidRequestContext);
  }

  override async update(id: number, updateDto: any, files: Express.Multer.File[] = [], isPartialUpdate = false, solidRequestContext: any = {}, isUpdate = false): Promise<AgentRegistry> {
    const { configVersion: _ignored, ...changes } = updateDto ?? {};
    const existing = await this.repo.findOne({ where: { id }, relations: { module: true, tags: true } });
    if (existing?.isSystem) {
      const editableChanges = pickEditableSystemAgentUpdates(existing, changes);
      const saved = await super.update(id, editableChanges, files, true, solidRequestContext, isUpdate);
      await markActiveAgentsDraft(this.entityManager, [saved.id]);
      return this.repo.findOne({ where: { id: saved.id } });
    }
    if (changes.isSystem === true || changes.isSystem === 'true') {
      throw new BadRequestException('Ordinary agents cannot be converted to system agents.');
    }
    delete changes.isSystem;
    if (
      'name' in changes &&
      changes.name !== undefined &&
      normalizeAgentHubName(changes.name) !== normalizeAgentHubName(existing?.name)
    ) {
      assertNotReservedSystemAgentName(changes.name);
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
    await markActiveAgentsDraft(this.entityManager, [saved.id]);
    return this.repo.findOne({ where: { id: saved.id } });
  }

  async updateDeployment(id: number, dto: UpdateAgentDeploymentDto) {
    return this.entityManager.transaction(async (manager) => {
      const repository = manager.getRepository(AgentRegistry);
      const agent = await repository.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!agent) throw new NotFoundException(`Agent ${id} was not found.`);
      if (agent.isSystem) {
        throw new BadRequestException(`Deployment settings for system agent "${agent.name}" cannot be modified.`);
      }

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

  override async delete(id: number, solidRequestContext: any = {}) {
    await this.assertNotSystemAgents([id]);
    return super.delete(id, solidRequestContext);
  }

  override async deleteMany(ids: number[], solidRequestContext: any = {}) {
    await this.assertNotSystemAgents(ids);
    return super.deleteMany(ids, solidRequestContext);
  }

  async activate(id: number, dto: ActivateAgentRegistryDto = {}): Promise<AgentRegistry> {
    return this.entityManager.transaction(async (manager) => {
      const agentRepository = manager.getRepository(AgentRegistry);
      const versionRepository = manager.getRepository(AgentConfigVersion);
      const agent = await agentRepository.findOne({ where: { id } });
      if (!agent) throw new NotFoundException(`Agent ${id} was not found.`);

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
