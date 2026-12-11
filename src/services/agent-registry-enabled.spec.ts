import { BadRequestException } from '@nestjs/common';
import { AgentRegistryService } from './agent-registry.service';

describe('the agent On/Off switch', () => {
    function setup(agent: any) {
        const saved: any[] = [];
        const agentRepository = {
            findOne: jest.fn(async () => agent),
            save: jest.fn(async (row: any) => { saved.push({ ...row }); return row; }),
        };
        const manager = { getRepository: jest.fn(() => agentRepository) };
        const service: any = Object.create(AgentRegistryService.prototype);
        service.entityManager = { transaction: jest.fn(async (callback: any) => callback(manager)) };
        return { service, saved };
    }

    it('turns a published agent off and on again without publishing anything', async () => {
        const agent = { id: 3, name: 'support', status: 'active', publishedVersionId: 11, configVersion: 4 };
        const { service, saved } = setup(agent);
        await service.setEnabled(3, false);
        await service.setEnabled(3, true);
        expect(saved.map((row) => row.status)).toEqual(['disabled', 'active']);
        // Only the status moves: the published version and its number stay as they were.
        expect(saved.every((row) => row.publishedVersionId === 11 && row.configVersion === 4)).toBe(true);
    });

    it('refuses to turn on an agent that was never published', async () => {
        const { service, saved } = setup({ id: 3, name: 'support', status: 'draft', publishedVersionId: null });
        await expect(service.setEnabled(3, true)).rejects.toThrow(BadRequestException);
        expect(saved).toEqual([]);
    });

    it('does nothing when the agent is already in that state', async () => {
        const { service, saved } = setup({ id: 3, name: 'support', status: 'disabled', publishedVersionId: 11 });
        await service.setEnabled(3, false);
        expect(saved).toEqual([]);
    });
});

describe('the model provider list', () => {
    function serviceWith(config: unknown) {
        const service: any = Object.create(AgentRegistryService.prototype);
        Object.defineProperty(service, 'settingService', { value: { getConfigValue: () => config } });
        return service as AgentRegistryService;
    }

    it('returns provider ids and a has-key flag, never the key itself', () => {
        const result = serviceWith(JSON.stringify({
            providers: {
                openai: { type: 'openai', apiKey: 'sk-secret' },
                bedrock: { type: 'bedrock', apiKey: '  ', region: 'us-east-1' },
            },
            models: { default: { providerId: 'openai', model: 'gpt-x' }, fast: { providerId: '', model: '' } },
        })).modelProviders();
        expect(result).toEqual({
            providers: [
                { id: 'openai', type: 'openai', region: null, hasKey: true },
                { id: 'bedrock', type: 'bedrock', region: 'us-east-1', hasKey: false },
            ],
            models: { default: { providerId: 'openai', model: 'gpt-x' }, fast: null },
        });
        expect(JSON.stringify(result)).not.toContain('sk-secret');
    });

    it('treats a missing or invalid setting as no providers', () => {
        expect(serviceWith(undefined).modelProviders()).toEqual({ providers: [], models: { default: null, fast: null } });
        expect(serviceWith('{not json').modelProviders()).toEqual({ providers: [], models: { default: null, fast: null } });
    });
});
