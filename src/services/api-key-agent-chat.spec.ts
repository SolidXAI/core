import { ForbiddenException } from '@nestjs/common';
import { createHash } from 'crypto';
import { AuthenticationController } from 'src/controllers/authentication.controller';
import { AGENT_CHAT_KEY_NAME, ApiKeyService, agentChatKeyTtlHours } from './api-key.service';

function build(user: any = { id: 7, active: true }) {
    const saved: any[] = [];
    const deleted: any[] = [];
    const expired = [{ id: 11 }, { id: 12 }];
    const repo: any = {
        manager: { findOne: jest.fn().mockResolvedValue(user) },
        find: jest.fn().mockResolvedValue(expired),
        delete: jest.fn(async (ids) => { deleted.push(ids); }),
        create: jest.fn((value) => value),
        save: jest.fn(async (value) => { saved.push(value); return value; }),
    };
    const service = new ApiKeyService(repo, {} as any, {} as any, {} as any);
    return { service, repo, saved, deleted };
}

describe('ApiKeyService.generateAgentChatKey', () => {
    const env = process.env.AGENT_HUB_CHAT_KEY_TTL_HOURS;
    afterEach(() => {
        if (env === undefined) delete process.env.AGENT_HUB_CHAT_KEY_TTL_HOURS;
        else process.env.AGENT_HUB_CHAT_KEY_TTL_HOURS = env;
    });

    it('mints a hashed key that expires in 12 hours, without needing isAllowedToGenerateApiKeys', async () => {
        const { service, saved } = build({ id: 7, active: true, isAllowedToGenerateApiKeys: false });
        const before = Date.now();
        const { apiKey, expiresAt } = await service.generateAgentChatKey(7);

        expect(apiKey).toMatch(/^sldx_[0-9a-f]{64}$/);
        expect(saved).toHaveLength(1);
        expect(saved[0].name).toBe(AGENT_CHAT_KEY_NAME);
        expect(saved[0].hashedKey).toBe(createHash('sha256').update(apiKey).digest('hex'));
        expect(saved[0].hashedKey).not.toContain(apiKey);
        expect(saved[0].expiresAt).toBe(expiresAt);
        const hours = (expiresAt.getTime() - before) / 3600_000;
        expect(hours).toBeGreaterThan(11.99);
        expect(hours).toBeLessThan(12.01);
    });

    it('deletes only this user\'s expired chat keys', async () => {
        const { service, repo, deleted } = build();
        await service.generateAgentChatKey(7);
        const where = repo.find.mock.calls[0][0].where;
        expect(where.user).toEqual({ id: 7 });
        expect(where.name).toBe(AGENT_CHAT_KEY_NAME);
        expect(where.expiresAt).toBeDefined();
        expect(deleted).toEqual([[11, 12]]);
    });

    it('refuses an inactive user', async () => {
        const { service, saved } = build({ id: 7, active: false });
        await expect(service.generateAgentChatKey(7)).rejects.toBeInstanceOf(ForbiddenException);
        expect(saved).toHaveLength(0);
    });

    it('reads the lifetime from AGENT_HUB_CHAT_KEY_TTL_HOURS, capped at 72', () => {
        process.env.AGENT_HUB_CHAT_KEY_TTL_HOURS = '2';
        expect(agentChatKeyTtlHours()).toBe(2);
        process.env.AGENT_HUB_CHAT_KEY_TTL_HOURS = '500';
        expect(agentChatKeyTtlHours()).toBe(72);
        process.env.AGENT_HUB_CHAT_KEY_TTL_HOURS = 'nope';
        expect(agentChatKeyTtlHours()).toBe(12);
    });
});

describe('AuthenticationController.generateAgentChatKey', () => {
    const user = { sub: 7, username: 'u', email: 'u@example.test', roles: [], permissions: [] };
    function controller() {
        const apiKeyService = { generateAgentChatKey: jest.fn().mockResolvedValue({ apiKey: 'k' }) };
        const instance = Object.create(AuthenticationController.prototype);
        instance.apiKeyService = apiKeyService;
        return { instance, apiKeyService };
    }

    it('mints for a signed-in session', async () => {
        const { instance, apiKeyService } = controller();
        await instance.generateAgentChatKey(user);
        expect(apiKeyService.generateAgentChatKey).toHaveBeenCalledWith(7);
    });

    it('refuses a request made with an API key, so a key cannot renew itself', () => {
        const { instance, apiKeyService } = controller();
        expect(() => instance.generateAgentChatKey({ ...user, apiKeyId: 3 })).toThrow(ForbiddenException);
        expect(apiKeyService.generateAgentChatKey).not.toHaveBeenCalled();
    });

    it('refuses an embed token', () => {
        const { instance } = controller();
        expect(() => instance.generateAgentChatKey({ ...user, portalApiKeyId: 3 })).toThrow(ForbiddenException);
    });
});
