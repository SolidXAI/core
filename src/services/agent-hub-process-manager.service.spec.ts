import { ServiceUnavailableException } from '@nestjs/common';
import { AgentHubProcessManagerService } from './agent-hub-process-manager.service';

describe('AgentHub integration enablement', () => {
    function setup(enabled: boolean | string, launcher = false) {
        const request = jest.fn().mockResolvedValue({ data: [] });
        const settings: Record<string, unknown> = {
            solidxAgentHubEnabled: enabled, solidAgentEnabled: launcher,
            solidxAgentHubBackendUrl: 'https://hub.example',
        };
        const service = new AgentHubProcessManagerService({ axiosRef: { request } } as any,
            { getConfigValue: (key: string) => settings[key] } as any);
        return { service, request };
    }

    it('blocks control-plane operations when integration is disabled, even if the launcher is enabled', async () => {
        const { service, request } = setup(false, true);
        await expect(service.listProcesses('Bearer admin')).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(await service.reseedCatalog('Bearer admin')).toBeNull();
        expect(request).not.toHaveBeenCalled();
    });

    it.each([true, 'true'])('allows operations and reseeding with hidden launcher and enabled=%s', async enabled => {
        const { service, request } = setup(enabled);
        await service.listProcesses('Bearer admin');
        await service.reseedCatalog('Bearer admin');
        expect(request.mock.calls.map(([args]) => args.url)).toEqual([
            'https://hub.example/api/processes', 'https://hub.example/api/catalog/reseed',
        ]);
    });

    it('sends whichever auth header object it receives, preserving Bearer strings for existing callers', async () => {
        const { service, request } = setup(true);
        await service.listProviders({ 'solidx-api-key': 'k-123' }, true);
        await service.saveProviderSettings({ Authorization: 'Bearer jwt' }, 'codex', { enabled: false });
        await service.listProcesses('Bearer legacy');

        expect(request.mock.calls.map(([args]) => args.headers)).toEqual([
            { 'solidx-api-key': 'k-123' },
            { Authorization: 'Bearer jwt' },
            { Authorization: 'Bearer legacy' },
        ]);

        request.mockClear();
        await service.getProviderCredentials({ 'solidx-api-key': 'k-123' }, 'opencode');
        await service.saveProviderCredentials({ Authorization: 'Bearer jwt' }, 'codex', { method: 'api_key', keys: { OPENAI_API_KEY: 'sk-1' } });
        expect(request.mock.calls.map(([args]) => ({ method: args.method, url: args.url, headers: args.headers, data: args.data }))).toEqual([
            { method: 'GET', url: 'https://hub.example/api/providers/opencode/credentials', headers: { 'solidx-api-key': 'k-123' }, data: undefined },
            { method: 'PUT', url: 'https://hub.example/api/providers/codex/credentials', headers: { Authorization: 'Bearer jwt' }, data: { method: 'api_key', keys: { OPENAI_API_KEY: 'sk-1' } } },
        ]);
    });
});
