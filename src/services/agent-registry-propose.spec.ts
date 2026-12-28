import { BadRequestException } from '@nestjs/common';
import { AgentRegistryService } from './agent-registry.service';
import { CRUDService } from './crud.service';

const aiSettings = JSON.stringify({
    models: {
        default: { providerId: 'provider-a', model: 'reasoning-model' },
        fast: { providerId: 'provider-b', model: 'fast-model' },
    },
    providers: { 'provider-a': { apiKey: 'key-a' }, 'provider-b': { apiKey: 'key-b' } },
});

function buildService(settingValue: any = aiSettings, takenNames: string[] = []) {
    const service: AgentRegistryService = Object.create(AgentRegistryService.prototype);
    const repo = { findOne: jest.fn(async ({ where }) => (takenNames.includes(where.name) ? { id: 1, name: where.name } : null)) };
    Object.assign(service, { entityManager: { getRepository: () => repo } });
    Object.defineProperty(service, 'settingService', { value: { getConfigValue: jest.fn(() => settingValue) } });
    return { service, repo };
}

describe('AgentRegistryService.propose', () => {
    let superCreate: jest.SpyInstance;
    beforeEach(() => {
        superCreate = jest.spyOn(CRUDService.prototype, 'create').mockImplementation(async (dto: any) => ({ id: 7, ...dto }));
    });
    afterEach(() => superCreate.mockRestore());

    it('creates a proposed solid-core agent with defaults from AI settings', async () => {
        const { service } = buildService();
        const context = { activeUser: { id: 3 } };
        const result = await service.propose({ title: ' Invoice triage ' }, context);

        expect(superCreate).toHaveBeenCalledTimes(1);
        const [dto, files, passedContext] = superCreate.mock.calls[0];
        expect(dto).toMatchObject({
            name: 'invoice-triage',
            title: 'Invoice triage',
            status: 'proposed',
            moduleUserKey: 'solid-core',
            reasoningModelKey: 'provider-a:reasoning-model',
            fastModelKey: 'provider-b:fast-model',
            requiredInputs: '[]',
            stepLimit: 100,
            turnStepLimit: 20,
            costLimit: 3,
            isBuiltin: false,
            configVersion: 1,
        });
        expect(dto.systemPrompt).toEqual(expect.any(String));
        expect(dto.systemPrompt.length).toBeGreaterThan(0);
        expect(dto).not.toHaveProperty('description');
        expect(files).toEqual([]);
        expect(passedContext).toBe(context);
        expect(result).toMatchObject({ id: 7, name: 'invoice-triage', status: 'proposed' });
    });

    it('stores the Agent Hub session that proposed the agent, when there is one', async () => {
        const { service } = buildService();
        await service.propose({ title: 'x' }, {}, ' session-1 ');
        await service.propose({ title: 'x' }, {});
        expect(superCreate.mock.calls[0][0].proposalSessionId).toBe('session-1');
        expect(superCreate.mock.calls[1][0]).not.toHaveProperty('proposalSessionId');
    });

    it('uses the module that was chosen', async () => {
        const { service } = buildService();
        await service.propose({ title: 'x', moduleUserKey: ' fees ' });
        expect(superCreate.mock.calls[0][0].moduleUserKey).toBe('fees');
    });

    it('falls back to the default title and name', async () => {
        const { service } = buildService();
        await service.propose({});
        expect(superCreate.mock.calls[0][0]).toMatchObject({ name: 'proposed-agent', title: 'Untitled agent' });
    });

    it('adds a suffix when the name is taken and avoids reserved names', async () => {
        const { service } = buildService(aiSettings, ['invoice-triage', 'invoice-triage-2', 'solidx-native-agent']);
        await service.propose({ title: 'Invoice Triage!' });
        await service.propose({ name: 'SolidX Native' });
        expect(superCreate.mock.calls[0][0].name).toBe('invoice-triage-3');
        expect(superCreate.mock.calls[1][0].name).toBe('solidx-native-agent-2');
    });

    it.each([
        ['missing settings', null],
        ['no fast model', JSON.stringify({ models: { default: { providerId: 'provider-a', model: 'm' } }, providers: { 'provider-a': { apiKey: 'k' } } })],
        ['provider without API key', JSON.stringify({ models: { default: { providerId: 'p', model: 'm' }, fast: { providerId: 'p', model: 'f' } }, providers: { p: {} } })],
    ])('rejects when AI settings lack models (%s)', async (_label, settingValue) => {
        const { service } = buildService(settingValue);
        await expect(service.propose({ title: 'x' })).rejects.toThrow(BadRequestException);
        expect(superCreate).not.toHaveBeenCalled();
    });
});

describe('AgentRegistryService.activate', () => {
    it('rejects proposed agents', async () => {
        const versionRepository = { findOne: jest.fn(), save: jest.fn(), create: jest.fn() };
        const agentRepository = { findOne: jest.fn(async () => ({ id: 1, status: 'proposed' })), save: jest.fn() };
        const manager = { getRepository: (entity: any) => (entity.name === 'AgentRegistry' ? agentRepository : versionRepository) };
        const service: AgentRegistryService = Object.create(AgentRegistryService.prototype);
        Object.assign(service, { entityManager: { transaction: (callback: any) => callback(manager) } });

        await expect(service.activate(1)).rejects.toThrow('Create the agent as a draft before activating it.');
        expect(versionRepository.save).not.toHaveBeenCalled();
        expect(agentRepository.save).not.toHaveBeenCalled();
    });
});
