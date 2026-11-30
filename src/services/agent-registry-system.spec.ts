import { BadRequestException } from '@nestjs/common';
import { AgentRegistryController } from '../controllers/agent-registry.controller';
import { AgentRegistryService, pickEditableSystemAgentUpdates } from './agent-registry.service';
import { AgentToolRegistryService } from './agent-tool-registry.service';
import { AgentSkillRegistryService } from './agent-skill-registry.service';
import { AgentToolService } from './agent-tool.service';
import { AgentSecretService } from './agent-secret.service';
import { CRUDService } from './crud.service';

describe('system agent protection', () => {
  const existingSystemAgent = () => ({
    id: 1,
    name: 'solidx-native',
    title: 'Solid Native',
    description: null,
    iconName: 'auto_awesome',
    systemPrompt: 'Prompt',
    requiredInputs: '[]',
    reasoningModelKey: 'google:gemini-flash',
    fastModelKey: 'google:gemini-flash',
    stepLimit: 100,
    turnStepLimit: 20,
    costLimit: '3',
    webhookUrl: null,
    status: 'active',
    configVersion: 1,
    isSystem: true,
    runner: null,
    minProcesses: 0,
    maxProcesses: null,
    processCpu: null,
    processMemory: null,
    module: { id: 1, name: 'solid-core' },
    tags: [{ id: 10, name: 'solidx' }],
  });

  afterEach(() => jest.restoreAllMocks());

  it('rejects creating isSystem agents and forces isSystem=false on allowed creates', async () => {
    const superCreate = jest.spyOn(CRUDService.prototype, 'create').mockResolvedValue({ id: 1 } as any);
    const superCreateMany = jest.spyOn(CRUDService.prototype, 'createMany').mockResolvedValue([{ id: 2 }] as any);
    const service = Object.create(AgentRegistryService.prototype) as any;
    const controller = new AgentRegistryController(service);

    await expect(controller.create({ name: 'bad', isSystem: true } as any, [])).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.insertMany([{ name: 'bad', isSystem: true } as any], [])).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create({ name: 'bad', isSystem: true })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.createMany([{ name: 'bad', isSystem: true }])).rejects.toBeInstanceOf(BadRequestException);

    await controller.create({ name: 'ok-agent', isSystem: 'false' } as any, []);
    await controller.insertMany([{ name: 'ok-bulk' } as any], []);
    expect(superCreate).toHaveBeenCalledWith(expect.objectContaining({ name: 'ok-agent', isSystem: false }), [], {});
    expect(superCreateMany).toHaveBeenCalledWith([expect.objectContaining({ name: 'ok-bulk', isSystem: false })], {});
  });

  it('allows full-payload PUT on system agents when only models, tuning, webhookUrl, and status change', () => {
    const editable = pickEditableSystemAgentUpdates(existingSystemAgent() as any, {
      id: 1,
      name: 'solidx-native',
      title: 'Solid Native',
      description: '',
      iconName: 'auto_awesome',
      requiredInputs: '[]',
      reasoningModelKey: 'openai:gpt-5',
      fastModelKey: 'openai:gpt-5-mini',
      temperatureReasoningModel: 0.4,
      topPFastModel: 0.9,
      reasoningEffortReasoningModel: 'medium',
      systemPrompt: 'Prompt',
      stepLimit: 100,
      turnStepLimit: 20,
      costLimit: 3,
      webhookUrl: 'https://hooks.example.com/agenthub/session-finished',
      runner: null,
      minProcesses: 0,
      maxProcesses: null,
      processCpu: null,
      processMemory: null,
      moduleId: 1,
      tagsIds: [10],
      tagsCommand: 'set',
      status: 'draft',
    });

    expect(editable).toEqual({
      reasoningModelKey: 'openai:gpt-5',
      fastModelKey: 'openai:gpt-5-mini',
      temperatureReasoningModel: 0.4,
      topPFastModel: 0.9,
      reasoningEffortReasoningModel: 'medium',
      webhookUrl: 'https://hooks.example.com/agenthub/session-finished',
      status: 'draft',
    });
  });

  it.each([
    ['name', { name: 'renamed' }],
    ['systemPrompt', { systemPrompt: 'changed' }],
    ['stepLimit', { stepLimit: 200 }],
    ['runner', { runner: 'docker' }],
    ['module', { moduleId: 2 }],
    ['tags', { tagsIds: [10, 11], tagsCommand: 'set' }],
    ['isSystem', { isSystem: false }],
    ['agentTools', { agentToolsIds: [5] }],
  ])('rejects modifying locked %s on a system agent', (_label, patch) => {
    expect(() => pickEditableSystemAgentUpdates(existingSystemAgent() as any, patch)).toThrow(BadRequestException);
  });

  it('routes system agent PUT updates with only editable fields', async () => {
    const existing = existingSystemAgent();
    const superUpdate = jest.spyOn(CRUDService.prototype, 'update').mockResolvedValue({ id: 1, status: 'active' } as any);
    const repo = { findOne: jest.fn(async () => existing) };
    const queryBuilder: any = {
      update: () => queryBuilder,
      set: () => queryBuilder,
      whereInIds: () => queryBuilder,
      andWhere: () => queryBuilder,
      execute: jest.fn(async () => undefined),
    };
    const service = Object.create(AgentRegistryService.prototype) as any;
    Object.assign(service, { repo, entityManager: { createQueryBuilder: () => queryBuilder } });
    const controller = new AgentRegistryController(service);

    await controller.update(1, { name: 'solidx-native', reasoningModelKey: 'anthropic:claude', status: 'disabled' } as any, []);

    expect(superUpdate).toHaveBeenCalledWith(1, { reasoningModelKey: 'anthropic:claude', status: 'disabled' }, [], true, {}, false);
  });

  it('rejects deployment updates and single/bulk deletes on system agents', async () => {
    const existing = existingSystemAgent();
    const superDelete = jest.spyOn(CRUDService.prototype, 'delete');
    const superDeleteMany = jest.spyOn(CRUDService.prototype, 'deleteMany');
    const manager = { getRepository: () => ({ findOne: async () => existing }) };
    const service = Object.create(AgentRegistryService.prototype) as any;
    Object.assign(service, {
      repo: { find: jest.fn(async () => [{ id: 1, name: 'solidx-native' }]) },
      entityManager: { transaction: (fn: any) => fn(manager) },
    });
    const controller = new AgentRegistryController(service);

    await expect(controller.updateDeployment(1, { runner: 'local' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.delete(1)).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.deleteMany([1, 2])).rejects.toBeInstanceOf(BadRequestException);
    expect(superDelete).not.toHaveBeenCalled();
    expect(superDeleteMany).not.toHaveBeenCalled();
  });

  it('blocks tool links for system agents while keeping secret links editable', async () => {
    jest.spyOn(CRUDService.prototype, 'create').mockResolvedValue({ id: 99 } as any);
    const systemAgentRepo = { find: jest.fn(async () => [{ id: 1, name: 'solidx-native' }]) };
    const linkRepo = { find: jest.fn(async () => [{ id: 50, agentRegistry: { id: 1, name: 'solidx-native', isSystem: true } }]) };
    const queryBuilder: any = {
      update: () => queryBuilder,
      set: () => queryBuilder,
      whereInIds: () => queryBuilder,
      andWhere: () => queryBuilder,
      execute: jest.fn(async () => undefined),
    };
    const entityManager = {
      getRepository: (target: any) => target?.name === 'AgentRegistry' ? systemAgentRepo : linkRepo,
      createQueryBuilder: () => queryBuilder,
    } as any;

    const toolService = new AgentToolService(entityManager, {} as any, {} as any);
    await expect(toolService.create({ agentRegistryId: 1, agentToolRegistryId: 2 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(toolService.delete(50)).rejects.toBeInstanceOf(BadRequestException);

    const secretService = new AgentSecretService(entityManager, {} as any, {} as any);
    await expect(secretService.create({ agentRegistryId: 1, secretId: 3, envVarName: 'API_KEY' })).resolves.toEqual({ id: 99 });
  });

  it('reserves built-in system agent names on create, bulk create, and non-system rename', async () => {
    const superCreate = jest.spyOn(CRUDService.prototype, 'create').mockResolvedValue({ id: 10 } as any);
    const superUpdate = jest.spyOn(CRUDService.prototype, 'update').mockResolvedValue({ id: 10 } as any);
    const queryBuilder: any = {
      update: () => queryBuilder,
      set: () => queryBuilder,
      whereInIds: () => queryBuilder,
      andWhere: () => queryBuilder,
      execute: jest.fn(async () => undefined),
    };
    const service = Object.create(AgentRegistryService.prototype) as any;
    Object.assign(service, {
      repo: { findOne: jest.fn(async () => ({ id: 10, name: 'custom-agent', isSystem: false })) },
      entityManager: { createQueryBuilder: () => queryBuilder },
    });
    const controller = new AgentRegistryController(service);

    for (const reserved of ['testhub', ' TestHub ', 'solidx-native', 'SOLIDX-NATIVE']) {
      await expect(controller.create({ name: reserved } as any, [])).rejects.toBeInstanceOf(BadRequestException);
      await expect(controller.insertMany([{ name: reserved } as any], [])).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.create({ name: reserved })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.createMany([{ name: reserved }])).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.update(10, { name: reserved })).rejects.toBeInstanceOf(BadRequestException);
    }

    await expect(service.update(10, { isSystem: true })).rejects.toBeInstanceOf(BadRequestException);
    await controller.create({ name: 'custom-agent' } as any, []);
    await service.update(10, { title: 'Updated Title', isSystem: 'false' });
    expect(superCreate).toHaveBeenCalledTimes(1);
    expect(superUpdate).toHaveBeenCalledWith(10, { title: 'Updated Title' }, [], false, {}, false);
  });

  it('blocks type=solidx and reserved test-hub names for tools and skills', async () => {
    const superCreate = jest.spyOn(CRUDService.prototype, 'create').mockResolvedValue({ id: 20 } as any);
    const superCreateMany = jest.spyOn(CRUDService.prototype, 'createMany').mockResolvedValue([{ id: 20 }] as any);
    const superUpdate = jest.spyOn(CRUDService.prototype, 'update').mockResolvedValue({ id: 20 } as any);
    const toolRepo = {
      find: jest.fn(async () => []),
      findOne: jest.fn(async () => ({ id: 20, name: 'my_tool', type: 'custom', sourceCode: 'pass' })),
    };
    const skillRepo = {
      find: jest.fn(async () => []),
      findOne: jest.fn(async () => ({ id: 21, name: 'my_skill', type: 'custom', body: 'hi' })),
    };
    const entityManager = { getRepository: () => ({ find: async () => [] }) } as any;

    const toolService = new AgentToolRegistryService(entityManager, toolRepo as any, {} as any, {} as any);
    const skillService = new AgentSkillRegistryService(entityManager, skillRepo as any, {} as any);

    await expect(toolService.create({ name: 'custom_probe', type: 'solidx', sourceCode: 'pass' } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(toolService.createMany([{ name: 'custom_probe', type: ' SolidX ', sourceCode: 'pass' } as any])).rejects.toBeInstanceOf(BadRequestException);
    await expect(toolService.create({ name: 'discover_mobile_elements', type: 'custom', sourceCode: 'pass' } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(toolService.create({ name: 'test_hub_coverage_report', type: 'custom', sourceCode: 'pass' } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(toolService.update(20, { type: 'solidx' } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(toolService.update(20, { name: 'test_hub_new_tool' } as any)).rejects.toBeInstanceOf(BadRequestException);

    await expect(skillService.create({ name: 'custom_skill', type: 'solidx', body: 'x' } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(skillService.createMany([{ name: 'mobile_app_discovery', type: 'custom', body: 'x' } as any])).rejects.toBeInstanceOf(BadRequestException);
    await expect(skillService.create({ name: 'solidx_ui_discovery', type: 'custom', body: 'x' } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(skillService.update(21, { type: 'solidx' } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(skillService.update(21, { name: 'test_hub_scenarios' } as any)).rejects.toBeInstanceOf(BadRequestException);

    await expect(toolService.create({ name: 'custom_probe', type: 'custom', sourceCode: 'pass' } as any)).resolves.toEqual({ id: 20 });
    await expect(toolService.createMany([{ name: 'custom_probe', type: 'custom', sourceCode: 'pass' } as any])).resolves.toEqual([{ id: 20 }]);
    await expect(toolService.update(20, { description: 'updated' } as any)).resolves.toEqual({ id: 20 });
    await expect(skillService.create({ name: 'custom_skill', type: 'custom', body: 'x' } as any)).resolves.toEqual({ id: 20 });
    await expect(skillService.update(21, { description: 'updated' } as any)).resolves.toEqual({ id: 20 });

    expect(superCreate).toHaveBeenCalledTimes(2);
    expect(superCreateMany).toHaveBeenCalledTimes(1);
    expect(superUpdate).toHaveBeenCalledTimes(2);
  });
});
