import 'reflect-metadata';
import { BadGatewayException, BadRequestException, ForbiddenException, GatewayTimeoutException, ServiceUnavailableException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AgentChatController } from '../controllers/agent-chat.controller';
import { AUTH_TYPE_KEY } from '../decorators/auth.decorator';
import { AuthType } from '../enums/auth-type.enum';
import { AgentChatService } from './agent-chat.service';

const user = { sub: 5, username: 'reviewer', email: 'reviewer@example.com', roles: ['Internal User'], permissions: [] };
const token = { agentToken: 'agent-token', wsUrl: 'wss://worker.example/ws/agent', httpUrl: 'https://worker.example' };

describe('host agent token exchange', () => {
    function setup(url = 'https://hub.example/') {
        const keys = { getDefaultKey: jest.fn(async () => 'private-api-key') };
        const settings = { getConfigValue: jest.fn((key: string): string | boolean => key === 'solidxAgentHubEnabled' ? true : url) };
        const post = jest.fn().mockResolvedValue({ data: { ...token, apiKey: 'must-not-be-relayed', user: { password: 'private' } } });
        const service = new AgentChatService(keys as any, settings as any, { axiosRef: { post } } as any);
        return { keys, settings, post, service };
    }

    it('uses the active user and server URL and returns only the bootstrap fields', async () => {
        const { service, keys, post, settings } = setup();
        await expect(service.createToken({ agentName: 'testhub' }, user)).resolves.toEqual({ ...token, user: { id: 5, username: 'reviewer' } });
        expect(keys.getDefaultKey).toHaveBeenCalledWith(5);
        expect(settings.getConfigValue).toHaveBeenCalledWith('solidxAgentHubBackendUrl');
        expect(post).toHaveBeenCalledWith('https://hub.example/api/agent/api-keys/embedded/me',
            { apiKey: 'private-api-key', agentName: 'testhub' }, { timeout: 20000, maxRedirects: 0 });
    });

    it('passes on what the agent asks for before a chat starts', async () => {
        const { service, post } = setup();
        const requiredInputs = [{ name: 'mailbox', dataType: 'externalConnection', providerCode: 'google' }];
        post.mockResolvedValueOnce({ data: { ...token, requiredInputs } });
        await expect(service.createToken({ agentId: 7 }, user)).resolves.toMatchObject({ requiredInputs });
    });

    it('rejects the retired runtime before retrieving credentials or contacting a backend', async () => {
        const { service, post, keys } = setup();
        await expect(service.createToken({ runtime: 'solidx', agentName: 'ozzy' } as any, user))
            .rejects.toBeInstanceOf(BadRequestException);
        expect(keys.getDefaultKey).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });

    it('honors integration enablement independently of launcher visibility', async () => {
        const { service, post, keys, settings } = setup();
        settings.getConfigValue.mockImplementation((key: string) => key === 'solidxAgentHubEnabled' ? false : 'https://hub.example');
        await expect(service.createToken({ agentName: 'ozzy' }, user)).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(keys.getDefaultKey).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });

    it('rejects missing agent references, invalid configuration and unavailable defaults before contacting the runtime', async () => {
        const { service, keys, post } = setup();
        await expect(service.createToken({}, user)).rejects.toBeInstanceOf(BadRequestException);
        keys.getDefaultKey.mockRejectedValueOnce(new ForbiddenException());
        await expect(service.createToken({ agentId: 7 }, user)).rejects.toBeInstanceOf(ForbiddenException);
        expect(post).not.toHaveBeenCalled();
        for (const url of ['', 'file:///tmp/runtime', 'https://key@example.com', 'https://hub.example?key=private']) {
            await expect(setup(url).service.createToken({ agentId: 7 }, user)).rejects.toBeInstanceOf(ServiceUnavailableException);
        }
    });

    it('never relays upstream validation bodies that may contain decrypted credentials', async () => {
        const { service, post } = setup();
        post.mockRejectedValue({ response: { status: 422, data: { detail: 'invalid private-api-key' } } });
        try { await service.createToken({ agentId: 7 }, user); throw new Error('Expected rejection'); }
        catch (error) {
            expect(error).toBeInstanceOf(BadGatewayException);
            expect(JSON.stringify(error)).not.toContain('private-api-key');
        }
    });

    it('reports an agent role denial as actionable 403 without relaying arbitrary upstream data', async () => {
        const { service, post } = setup();
        post.mockRejectedValueOnce({ response: { status: 403, data: { detail: 'Agent role is required', apiKey: 'private-api-key' } } });
        await expect(service.createToken({ agentId: 14 }, user)).rejects.toMatchObject({
            status: 403, response: { reason: 'AGENT_ROLE_REQUIRED', message: expect.stringContaining("Roles tab") },
        });
        post.mockRejectedValueOnce({ response: { status: 403, data: { detail: 'private-api-key' } } });
        await expect(service.createToken({ agentId: 14 }, user)).rejects.toThrow('Agent runtime rejected the token exchange');
    });

    it('handles timeouts, worker startup, network errors and invalid success responses', async () => {
        const { service, post } = setup();
        post.mockRejectedValueOnce({ code: 'ECONNABORTED' });
        await expect(service.createToken({ agentId: 7 }, user)).rejects.toBeInstanceOf(GatewayTimeoutException);
        post.mockRejectedValueOnce({ response: { status: 503, data: { detail: 'Worker is starting' } } });
        await expect(service.createToken({ agentId: 7 }, user)).rejects.toThrow('Worker is starting');
        post.mockRejectedValueOnce({ code: 'ECONNREFUSED' });
        await expect(service.createToken({ agentId: 7 }, user)).rejects.toBeInstanceOf(ServiceUnavailableException);
        post.mockResolvedValueOnce({ data: { ...token, wsUrl: 'javascript:alert(1)' } });
        await expect(service.createToken({ agentId: 7 }, user)).rejects.toBeInstanceOf(BadGatewayException);
        post.mockResolvedValueOnce({ data: { ...token, agentToken: '' } });
        await expect(service.createToken({ agentId: 7 }, user)).rejects.toBeInstanceOf(BadGatewayException);
    });

    it('requires bearer authentication, forbids portal sessions and disables response caching', async () => {
        const { service, post } = setup();
        const controller = new AgentChatController(service);
        expect(new Reflector().get(AUTH_TYPE_KEY, AgentChatController)).toEqual([AuthType.Bearer]);
        expect(() => controller.createToken({ agentId: 7 }, { ...user, portalApiKeyId: 99 })).toThrow(ForbiddenException);
        expect(post).not.toHaveBeenCalled();
        expect(Reflect.getMetadata('__headers__', controller.createToken)).toContainEqual({ name: 'Cache-Control', value: 'no-store' });
    });
});
