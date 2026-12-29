import axios, { AxiosError } from 'axios';
import { ExternalConnectionService } from './external-connection.service';
import { ExternalConnectionActivity } from '../entities/external-connection-activity.entity';
import { ExternalConnectionCredential } from '../entities/external-connection-credential.entity';
import { ExternalConnectionProvider } from '../entities/external-connection-provider.entity';
import { ExternalConnectionState } from '../entities/external-connection-state.entity';
import { ExternalConnection } from '../entities/external-connection.entity';
import { User } from '../entities/user.entity';
import { EncryptionService } from './encryption.service';
import { ExternalAuthenticationAdapterFactory } from '../factories/external-authentication-adapter.factory';
import { OAuth2AuthenticationAdapter, validateExternalOAuthUrl } from '../adapters/external-authentication/oauth2-authentication.adapter';
import { apiKeyAdapters, builtInAdapters } from '../adapters/external-authentication/providers';
import { authenticationTypesTransformer } from '../adapters/external-authentication/authentication-types';
import { definition as github } from '../adapters/external-authentication/providers/github/definition';
import { staticExternalPermissions } from '../helpers/external-connection-permissions';

const permissions = [...staticExternalPermissions, 'ExternalConnectionExecutionController.execute', 'ExternalConnectionController.authorize'];
const actor: any = { sub: 1, roles: ['Admin'], permissions };
const other: any = { sub: 2, roles: ['Admin'], permissions };
const KEY = 'test-key-one', NEXT = 'test-key-two';
const keyProvider = { name: 'GitHub', code: 'github', baseUrl: github.baseUrl, authenticationTypes: ['api_key'] };
const oauthFields = { clientId: 'client-id', clientSecret: 'client-secret', authorizationUrl: github.authorizationUrl, tokenUrl: github.tokenUrl,
    profileUrl: github.profileUrl, scopes: github.scopes };

function harness() {
    const tables = new Map<any, Map<number, any>>();
    const table = (type: any) => { if (!tables.has(type)) tables.set(type, new Map()); return tables.get(type)!; };
    const matches = (row: any, criteria: any) => Object.entries(criteria).every(([k, v]) => row[k] === v);
    const find = (type: any, where: any) => [...table(type).values()].find(row => matches(row, where)) || null;
    const m: any = {
        create: (type: any, props: any) => Object.assign(new type(), props),
        save: async (row: any) => { const key = row instanceof ExternalConnectionState ? row.connectionId : (row.id ??= table(row.constructor).size + 1); table(row.constructor).set(key, row); return row; },
        delete: async (type: any, criteria: any) => { for (const [k, row] of table(type)) if (matches(row, criteria)) table(type).delete(k); },
        findOne: async (type: any, opts: any) => find(type, opts.where),
        getRepository: (type: any) => ({
            create: (props: any) => m.create(type, props), save: m.save,
            existsBy: async (criteria: any) => !!find(type, criteria), findOneBy: async (criteria: any) => find(type, criteria),
            findOne: async (opts: any) => find(type, opts.where),
            countBy: async (criteria: any) => [...table(type).values()].filter(row => matches(row, criteria)).length,
            findAndCount: async () => [[...table(type).values()], table(type).size],
            createQueryBuilder: () => {
                let query: any = {};
                const q: any = { addSelect: () => q, setLock: () => q, getOne: async () => find(type, query),
                    where: (sql: string, params: any) => { query = sql.startsWith('provider.') ? { id: params.id } : { connectionId: params.id }; return q; } };
                return q;
            },
        }),
    };
    table(User).set(1, Object.assign(new User(), { id: 1, active: true, forcePasswordChange: false, roles: [{ name: 'Admin', permissions: permissions.map(name => ({ name })) }] }));
    const svc = new ExternalConnectionService({ manager: m, getRepository: m.getRepository, transaction: async (cb: any) => cb(m) } as any,
        new ExternalAuthenticationAdapterFactory(new OAuth2AuthenticationAdapter()));
    return { svc, table };
}
const refused = (status: number) => new AxiosError('refused ' + KEY, 'ERR', { headers: { Authorization: 'Bearer ' + KEY } } as any, null, { status } as any);
const ENV = process.env;
let get: jest.SpyInstance, post: jest.SpyInstance, request: jest.SpyInstance;
beforeEach(() => {
    process.env = { ...ENV, APP_ENCRYPTION_KEY: 'external-test-key', EXTERNAL_CONNECTION_CALLBACK_BASE_URL: 'http://localhost:3000/api/external-connection/oauth/callback' };
    get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { id: 7, login: 'octo' } });
    post = jest.spyOn(axios, 'post').mockRejectedValue(new Error('no OAuth call expected'));
    request = jest.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: '{"id":7}', headers: {} });
});
afterEach(() => { process.env = ENV; jest.restoreAllMocks(); });

async function pending(h: ReturnType<typeof harness>, provider: any = keyProvider) {
    const p = await h.svc.createProvider(provider, actor);
    const c = await h.svc.createConnection({ name: 'My GitHub', providerId: p.id, authenticationType: 'api_key' }, actor);
    return { p, c };
}
async function connected(h: ReturnType<typeof harness>, provider?: any) {
    const x = await pending(h, provider);
    await h.svc.setCredential(x.c.id, { secret: KEY }, actor);
    return x;
}
const stored = (h: ReturnType<typeof harness>) => [...h.table(ExternalConnectionCredential).values()][0];
const decrypt = (value: string) => new EncryptionService(process.env.APP_ENCRYPTION_KEY).decrypt(value);
async function run(h: ReturnType<typeof harness>, connectionId: number) {
    h.table(ExternalConnectionActivity).set(999, { executionId: 'run', actorUserId: 1, connectionId, status: 'started', operation: 'github.user' });
    return h.svc.executeWithCredential({ connectionId, operation: 'github.user' } as any, 1, 'run');
}

describe('provider authentication methods', () => {
    it('defaults to OAuth and offers keys only where SolidX can verify them', async () => {
        const h = harness();
        expect((await h.svc.createProvider({ name: 'OAuth only', code: 'github', baseUrl: github.baseUrl, ...oauthFields }, actor)).authenticationTypes).toEqual(['oauth2_authorization_code']);
        for (const code of ['google', 'my-service'])
            await expect(h.svc.createProvider({ ...keyProvider, name: code, code }, actor)).rejects.toThrow('does not support API keys');
        for (const authenticationTypes of [[], ['password'], 'api_key'])
            await expect(h.svc.createProvider({ ...keyProvider, authenticationTypes }, actor)).rejects.toThrow('at least one supported');
    });
    it('needs OAuth settings only when OAuth is allowed', async () => {
        const h = harness();
        expect(await h.svc.createProvider(keyProvider, actor)).toMatchObject({ authenticationTypes: ['api_key'], clientId: null, scopes: null });
        await expect(h.svc.createProvider({ ...keyProvider, name: 'Both', authenticationTypes: ['oauth2_authorization_code', 'api_key'] }, actor)).rejects.toThrow();
        await expect(h.svc.createProvider({ ...keyProvider, name: 'Extra', clientId: 'x' }, actor)).rejects.toThrow('only used when OAuth is allowed');
        await expect(h.svc.createProvider({ ...keyProvider, name: 'Other host', baseUrl: 'https://api.linkedin.com/' }, actor)).rejects.toThrow('Invalid endpoints');
    });
    it('refuses to add OAuth or rotate a client secret on a key-only provider', async () => {
        const h = harness(), p = await h.svc.createProvider(keyProvider, actor);
        await expect(h.svc.updateProvider(p.id, { authenticationTypes: ['oauth2_authorization_code', 'api_key'] }, actor)).rejects.toThrow('separate provider');
        await expect(h.svc.updateProvider(p.id, { clientSecret: 'x' }, actor)).rejects.toThrow('no OAuth client');
    });
    it('stores the list as JSON and allows nothing when it is unreadable', () => {
        expect(authenticationTypesTransformer.from(authenticationTypesTransformer.to(['api_key']) as string)).toEqual(['api_key']);
        for (const bad of [null, '', 'api_key', '{}', '["other"]']) expect(authenticationTypesTransformer.from(bad)).toEqual([]);
    });
    it.each(Object.keys(apiKeyAdapters))('%s verifies keys only on its own hosts, over a header', code => {
        const definition = (builtInAdapters[code] as any).capabilities, key = definition.apiKey, verify = validateExternalOAuthUrl(key.verify.url);
        expect([definition.baseUrl, definition.profileUrl].map(u => new URL(u).host)).toContain(verify.host);
        expect(verify.search).toBe('');
        expect(apiKeyAdapters[code].headers('k')).toEqual({ [key.header.name]: (key.header.prefix ?? '') + 'k' });
    });
    it('has a key adapter for every definition that offers keys, and no others', () => {
        const offered = Object.entries(builtInAdapters).filter(([, a]) => (a as any).capabilities.apiKey).map(([code]) => code);
        expect(Object.keys(apiKeyAdapters)).toEqual(offered);
    });
});

describe('API key connections', () => {
    it('asks for a method when the provider allows both and never changes it later', async () => {
        const h = harness(), p = await h.svc.createProvider({ ...keyProvider, ...oauthFields, authenticationTypes: ['api_key', 'oauth2_authorization_code'] }, actor);
        await expect(h.svc.createConnection({ name: 'A', providerId: p.id }, actor)).rejects.toThrow('Choose an authentication type');
        const c = await h.svc.createConnection({ name: 'A', providerId: p.id, authenticationType: 'api_key' }, actor);
        await expect(h.svc.updateConnection(c.id, { authenticationType: 'oauth2_authorization_code' }, actor)).rejects.toThrow('Invalid or unsupported fields');
        const only = await h.svc.createProvider({ ...keyProvider, name: 'Keys only' }, actor);
        expect((await h.svc.createConnection({ name: 'B', providerId: only.id }, actor)).authenticationType).toBe('api_key');
        await expect(h.svc.createConnection({ name: 'C', providerId: only.id, authenticationType: 'oauth2_authorization_code' }, actor)).rejects.toThrow('does not allow');
    });
    it('verifies, encrypts and connects without returning or logging the key', async () => {
        const h = harness(), { c } = await pending(h);
        const result = await h.svc.setCredential(c.id, { secret: KEY, expiresAt: '2999-01-01T00:00:00.000Z' }, actor);
        expect(result).toMatchObject({ ok: true, status: 'connected', externalAccountId: '7', externalAccountName: 'octo', grantedScopes: null });
        expect(get).toHaveBeenCalledWith('https://api.github.com/user', expect.objectContaining({ maxRedirects: 0, headers: expect.objectContaining({ Authorization: 'Bearer ' + KEY, 'User-Agent': 'SolidX' }) }));
        expect(stored(h)).toMatchObject({ refreshToken: null, tokenType: 'ApiKey' });
        expect(stored(h).accessToken).not.toContain(KEY);
        expect(decrypt(stored(h).accessToken)).toBe(KEY);
        const status = await h.svc.status(c.id, actor), activity = [...h.table(ExternalConnectionActivity).values()];
        expect(status).toMatchObject({ hasCredential: true, canRefresh: false, remoteRevocationSupported: false, apiKey: { label: 'Personal access token' } });
        expect(activity.map(a => [a.eventType, a.status])).toEqual([['set_credential', 'success']]);
        expect(JSON.stringify([result, status, activity])).not.toContain(KEY);
    });
    it('saves nothing for a refused key, and keeps the working key when a replacement is refused', async () => {
        const h = harness(), { c } = await pending(h);
        get.mockRejectedValueOnce(refused(401));
        const error = await h.svc.setCredential(c.id, { secret: KEY }, actor).catch(e => e);
        expect(error.getStatus()).toBe(400);
        expect(JSON.stringify([error, error.message, error.cause])).not.toContain(KEY);
        expect(h.table(ExternalConnectionCredential).size).toBe(0);
        expect((await h.svc.status(c.id, actor)).status).toBe('pending');
        await h.svc.setCredential(c.id, { secret: KEY }, actor);
        for (const [failure, status] of [[refused(401), 400], [refused(500), 503]] as const) {
            get.mockRejectedValueOnce(failure);
            expect((await h.svc.setCredential(c.id, { secret: NEXT }, actor).catch(e => e)).getStatus()).toBe(status);
            expect(decrypt(stored(h).accessToken)).toBe(KEY);
        }
        await h.svc.setCredential(c.id, { secret: NEXT }, actor);
        expect(decrypt(stored(h).accessToken)).toBe(NEXT);
        expect(h.table(ExternalConnectionCredential).size).toBe(1);
    });
    it('refuses a key for a different account until disconnected', async () => {
        const h = harness(), { c } = await connected(h);
        get.mockResolvedValue({ data: { id: 8, login: 'someone-else' } });
        await expect(h.svc.setCredential(c.id, { secret: NEXT }, actor)).rejects.toThrow('different external account');
        expect(decrypt(stored(h).accessToken)).toBe(KEY);
        await h.svc.revoke(c.id, actor);
        await expect(h.svc.setCredential(c.id, { secret: NEXT }, actor)).resolves.toMatchObject({ externalAccountId: '8' });
    });
    it('rejects malformed input without calling the provider', async () => {
        const h = harness(), { c } = await pending(h);
        for (const body of [{}, { secret: '' }, { secret: 'a\r\nX-Other: 1' }, { secret: ' a' }, { secret: 5 }, { secret: 'x'.repeat(4097) }, { secret: KEY, expiresAt: '2001-01-01' },
            { secret: KEY, expiresAt: 'soon' }, { secret: KEY, header: 'X-Key' }, { secret: KEY, url: 'https://example.com' }, [KEY]])
            await expect(h.svc.setCredential(c.id, body, actor)).rejects.toMatchObject({ status: 400 });
        await expect(h.svc.setCredential(c.id, { secret: KEY }, other)).rejects.toThrow('Connection not found');
        expect(get).not.toHaveBeenCalled();
    });
    it('keeps the two methods apart', async () => {
        const h = harness(), { p, c } = await connected(h, { ...keyProvider, ...oauthFields, authenticationTypes: ['oauth2_authorization_code', 'api_key'] });
        await expect(h.svc.authorize(c.id, actor)).rejects.toThrow('uses an API key');
        await expect(h.svc.refresh(c.id, actor)).rejects.toThrow('cannot be refreshed');
        const oauth = await h.svc.createConnection({ name: 'Signed in', providerId: p.id, authenticationType: 'oauth2_authorization_code' }, actor);
        await expect(h.svc.setCredential(oauth.id, { secret: NEXT }, actor)).rejects.toThrow('uses OAuth sign-in');
        await expect(h.svc.authorize(oauth.id, actor)).resolves.toHaveProperty('authorizationUrl');
    });
    it('sends the key only to the provider API, and never to an OAuth endpoint on disconnect', async () => {
        const h = harness(), { p, c } = await connected(h, { ...keyProvider, ...oauthFields, authenticationTypes: ['oauth2_authorization_code', 'api_key'] });
        const revoke = jest.spyOn(builtInAdapters.github, 'revoke');
        h.table(ExternalConnectionProvider).get(p.id).revocationUrl = 'https://api.github.com/revoke';
        await expect(run(h, c.id)).resolves.toMatchObject({ status: 200, refreshed: false });
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][0].headers.Authorization).toBe('Bearer ' + KEY);
        expect(new URL(request.mock.calls[0][0].url).host).toBe('api.github.com');
        await expect(h.svc.revoke(c.id, actor)).resolves.toMatchObject({ ok: true, remoteRevoked: false, status: 'revoked' });
        expect(h.table(ExternalConnectionCredential).size).toBe(0);
        expect(revoke).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });
    it('hides a response that repeats the key', async () => {
        const h = harness(), { c } = await connected(h);
        request.mockResolvedValueOnce({ status: 200, data: JSON.stringify({ echo: KEY }), headers: {} });
        await expect(run(h, c.id)).rejects.toThrow('PROVIDER_ERROR');
    });
    it('stops when its expiry date passes and says to enter a new key', async () => {
        const h = harness(), { c } = await connected(h);
        stored(h).expiresAt = new Date(Date.now() - 1000);
        await expect(run(h, c.id)).rejects.toThrow('REAUTHORIZATION_REQUIRED');
        expect(request).not.toHaveBeenCalled();
        expect(await h.svc.status(c.id, actor)).toMatchObject({ status: 'expired', lastError: 'Key expired; enter a new key' });
        await expect(h.svc.setCredential(c.id, { secret: NEXT }, actor)).resolves.toMatchObject({ status: 'connected' });
    });
    it('tests the stored key and reports a key that stopped working', async () => {
        const h = harness(), { c } = await connected(h);
        await expect(h.svc.test(c.id, actor)).resolves.toMatchObject({ ok: true, status: 'connected' });
        get.mockRejectedValueOnce(refused(401));
        await expect(h.svc.test(c.id, actor)).resolves.toMatchObject({ ok: false, status: 'expired', lastError: 'The provider rejected this key; enter a new key' });
        await expect(run(h, c.id)).rejects.toThrow('REAUTHORIZATION_REQUIRED');
        expect(request).not.toHaveBeenCalled();
        await expect(h.svc.test(c.id, actor)).resolves.toMatchObject({ ok: true, status: 'connected', lastError: null });
    });
    it('stops at once when the provider turns keys off, but can still be disconnected', async () => {
        const h = harness(), { p, c } = await connected(h, { ...keyProvider, ...oauthFields, authenticationTypes: ['oauth2_authorization_code', 'api_key'] });
        expect((await h.svc.getProvider(p.id, actor) as any).connectionCounts).toEqual({ oauth2_authorization_code: 0, api_key: 1 });
        await h.svc.updateProvider(p.id, { authenticationTypes: ['oauth2_authorization_code'] }, actor);
        await expect(run(h, c.id)).rejects.toThrow('PROVIDER_DISABLED');
        await expect(h.svc.test(c.id, actor)).rejects.toThrow('Provider is unavailable');
        await expect(h.svc.setCredential(c.id, { secret: NEXT }, actor)).rejects.toThrow('Provider is unavailable');
        expect((await h.svc.status(c.id, actor)).providerActive).toBe(false);
        await expect(h.svc.revoke(c.id, actor)).resolves.toMatchObject({ ok: true });
        expect(request).not.toHaveBeenCalled();
    });
    it('shows the connection as expired as soon as the provider rejects its key', async () => {
        const h = harness(), { c } = await connected(h);
        request.mockResolvedValueOnce({ status: 401, data: '{"message":"Bad credentials"}', headers: {} });
        await expect(run(h, c.id)).resolves.toMatchObject({ status: 401, rejected: true });
        expect(await h.svc.status(c.id, actor)).toMatchObject({ status: 'expired', hasCredential: true, lastError: 'The provider rejected this key; enter a new key' });
        await expect(run(h, c.id)).rejects.toThrow('REAUTHORIZATION_REQUIRED');
        expect(request).toHaveBeenCalledTimes(1);
        await expect(h.svc.setCredential(c.id, { secret: NEXT }, actor)).resolves.toMatchObject({ status: 'connected', lastError: null });
        await expect(run(h, c.id)).resolves.toMatchObject({ status: 200, rejected: false });
    });
    it('leaves a key that was replaced during the call alone', async () => {
        const h = harness(), { c } = await connected(h);
        request.mockImplementationOnce(async () => { await h.svc.setCredential(c.id, { secret: NEXT }, actor); return { status: 401, data: '{}', headers: {} }; });
        await expect(run(h, c.id)).resolves.toMatchObject({ status: 401 });
        expect((await h.svc.status(c.id, actor)).status).toBe('connected');
    });
    it.each([403, 404, 429, 500])('does not change the connection when the provider answers %s', async status => {
        const h = harness(), { c } = await connected(h);
        request.mockResolvedValueOnce({ status, data: '{}', headers: {} });
        await expect(run(h, c.id)).resolves.toMatchObject({ status, rejected: false });
        expect((await h.svc.status(c.id, actor)).status).toBe('connected');
    });
    it('records why an action failed, without the key or the provider response', async () => {
        const h = harness(), { p, c } = await connected(h, { ...keyProvider, ...oauthFields, authenticationTypes: ['oauth2_authorization_code', 'api_key'] });
        const last = () => { const rows = [...h.table(ExternalConnectionActivity).values()]; return rows[rows.length - 1]; };
        const attempt = async (work: () => Promise<any>) => { await work().catch(() => undefined); return last(); };
        const enter = (body: any = { secret: NEXT }) => attempt(() => h.svc.setCredential(c.id, body, actor));
        get.mockRejectedValueOnce(refused(401));
        expect(await enter()).toMatchObject({ status: 'failed', errorCode: 'CREDENTIAL_REJECTED', errorMessage: 'The provider did not accept this key' });
        get.mockRejectedValueOnce(refused(500));
        expect(await enter()).toMatchObject({ errorCode: 'PROVIDER_ERROR' });
        get.mockResolvedValueOnce({ data: { id: 8, login: 'someone-else' } });
        expect(await enter()).toMatchObject({ errorCode: 'ACCOUNT_MISMATCH' });
        expect(await enter({ secret: 'has space' })).toMatchObject({ errorCode: 'INVALID_REQUEST' });
        expect(await attempt(() => h.svc.refresh(c.id, actor))).toMatchObject({ eventType: 'refresh', errorCode: 'INVALID_REQUEST' });
        get.mockResolvedValueOnce({ data: { id: 8 } });
        expect(await attempt(() => h.svc.test(c.id, actor))).toMatchObject({ eventType: 'test', status: 'failed', errorCode: 'ACCOUNT_MISMATCH' });
        get.mockRejectedValueOnce(refused(500));
        expect(await attempt(() => h.svc.test(c.id, actor))).toMatchObject({ errorCode: 'PROVIDER_ERROR', errorMessage: 'External connection test failed' });
        stored(h).expiresAt = new Date(0);
        expect(await attempt(() => h.svc.test(c.id, actor))).toMatchObject({ errorCode: 'CREDENTIAL_EXPIRED' });
        await h.svc.updateProvider(p.id, { authenticationTypes: ['oauth2_authorization_code'] }, actor);
        expect(await enter()).toMatchObject({ errorCode: 'PROVIDER_DISABLED' });
        await h.svc.revoke(c.id, actor);
        expect(last()).toMatchObject({ eventType: 'revoke', status: 'success' });
        expect(last().errorCode ?? null).toBeNull();
        const log = JSON.stringify([...h.table(ExternalConnectionActivity).values()]);
        for (const text of [KEY, NEXT, 'refused', 'someone-else']) expect(log).not.toContain(text);
    });
    it('never logs the text of an unexpected error', async () => {
        const h = harness(), { c } = await connected(h);
        delete process.env.APP_ENCRYPTION_KEY;
        jest.spyOn(h.svc as any, 'credential').mockRejectedValue(new Error('driver detail ' + KEY));
        await expect(h.svc.test(c.id, actor)).rejects.toThrow();
        const rows = [...h.table(ExternalConnectionActivity).values()];
        expect(rows[rows.length - 1]).toMatchObject({ status: 'failed', errorCode: 'LIFECYCLE_FAILED', errorMessage: null });
    });
});
