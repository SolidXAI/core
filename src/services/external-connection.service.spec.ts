import { createHash } from 'crypto';
import { instanceToPlain, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { getMetadataArgsStorage } from 'typeorm';
import { ExternalConnectionService } from './external-connection.service';
import { ExternalConnectionProvider } from '../entities/external-connection-provider.entity';
import { ExternalConnection } from '../entities/external-connection.entity';
import { ExternalConnectionCredential } from '../entities/external-connection-credential.entity';
import { ExternalConnectionActivity } from '../entities/external-connection-activity.entity';
import { ExternalConnectionState } from '../entities/external-connection-state.entity';
import { staticExternalPermissions } from '../helpers/external-connection-permissions';
import { User } from '../entities/user.entity';
import { EncryptionService } from './encryption.service';
import { ExternalAuthenticationAdapterFactory } from '../factories/external-authentication-adapter.factory';
import { ExternalOAuthError, OAuth2AuthenticationAdapter, validateExternalOAuthUrl } from '../adapters/external-authentication/oauth2-authentication.adapter';
import { CreateModelMetadataDto } from '../dtos/create-model-metadata.dto';
import { safeExternalConnectionUrl } from '../interceptors/logging.interceptor';
import metadata from '../seeders/seed-data/solid-core-metadata.json';

const actor: any = { sub: 1, roles: ['Admin'], permissions: staticExternalPermissions };
const other: any = { sub: 2, roles: ['Admin'], permissions: staticExternalPermissions };
const providerBody = { name: 'Google', code: 'google', clientId: 'client-id', clientSecret: 'client-secret',
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token',
    revocationUrl: 'https://oauth2.googleapis.com/revoke', profileUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
    baseUrl: 'https://www.googleapis.com/', scopes: 'openid email' };

function harness() {
    const tables = new Map<any, Map<number, any>>();
    const table = (type: any) => { if (!tables.has(type)) tables.set(type, new Map()); return tables.get(type)!; };
    const matches = (row: any, criteria: any) => Object.entries(criteria).every(([k, v]) => row[k] === v);
    const find = (type: any, where: any) => [...table(type).values()].find(row => matches(row, where)) || null;
    const m: any = {
        create: (type: any, props: any) => Object.assign(new type(), props),
        save: async (row: any) => {
            const key = row instanceof ExternalConnectionState ? row.connectionId : (row.id ??= table(row.constructor).size + 1);
            table(row.constructor).set(key, row); return row;
        },
        delete: async (type: any, criteria: any) => {
            for (const [k, row] of table(type)) if (matches(row, criteria)) table(type).delete(k);
        },
        findOne: jest.fn(async (type: any, opts: any) => find(type, opts.where)),
        getRepository: (type: any) => ({
            create: (props: any) => m.create(type, props),
            save: m.save,
            existsBy: async (criteria: any) => !!find(type, criteria),
            findOneBy: async (criteria: any) => find(type, criteria),
            createQueryBuilder: () => {
                let query: any = {};
                const q: any = {
                    addSelect: () => q, setLock: () => q,
                    where: (sql: string, params: any) => {
                        query = sql.startsWith('provider.') ? { id: params.id }
                            : { connectionId: params.id, ...(params.hash ? { stateHash: params.hash } : {}) };
                        return q;
                    },
                    getOne: async () => find(type, query),
                };
                return q;
            },
        }),
    };
    table(User).set(1, Object.assign(new User(), { id: 1, active: true, forcePasswordChange: false, roles: [{ name: 'Admin', permissions: [...staticExternalPermissions,'ExternalConnectionController.authorize'].map(name => ({name})) }] }));
    const factory = new ExternalAuthenticationAdapterFactory(new OAuth2AuthenticationAdapter());
    const oauth = factory.get(Object.assign(new ExternalConnectionProvider(), providerBody, { authenticationType: 'oauth2_authorization_code' }));
    jest.spyOn(oauth, 'exchange').mockResolvedValue({ accessToken: 'access-token', refreshToken: 'refresh-token', expiresIn: 3600 });
    jest.spyOn(oauth, 'profile').mockResolvedValue({ id: 'google-sub', name: 'test@example.com' });
    jest.spyOn(oauth, 'refresh').mockResolvedValue({ accessToken: 'next-token', expiresIn: 3600 });
    jest.spyOn(oauth, 'revoke').mockResolvedValue(undefined);
    const svc = new ExternalConnectionService({ manager: m, getRepository: m.getRepository, transaction: async (cb: any) => cb(m) } as any, factory);
    return { svc, table, oauth, m };
}
const ENV = process.env;
beforeEach(() => { process.env = { ...ENV, APP_ENCRYPTION_KEY: 'external-test-key', EXTERNAL_CONNECTION_CALLBACK_BASE_URL: 'http://localhost:3000/api/external-connection/oauth/callback' }; });
afterEach(() => { process.env = ENV; jest.restoreAllMocks(); });

describe('Pass 1 external connections', () => {
    async function create(h: ReturnType<typeof harness>) {
        const p = await h.svc.createProvider(providerBody, actor);
        const c = await h.svc.createConnection({ name: 'My Google', providerId: p.id }, actor);
        return { p, c };
    }
    async function connect(h: ReturnType<typeof harness>) {
        const { p, c } = await create(h);
        const a = await h.svc.authorize(c.id, actor);
        const state = new URL(a.authorizationUrl).searchParams.get('state')!;
        await expect(h.svc.callback('google', state, a.browser, 'auth-code')).resolves.toMatchObject({ status: 'connected' });
        return { p, c, a, state };
    }
    it('exposes only built-in definitions and setup guidance to administrators', () => {
        const h = harness();
        const definitions = h.svc.providerDefinitions(actor);
        expect(definitions.map(p => p.code)).toEqual(['google', 'microsoft', 'facebook', 'linkedin', 'x', 'github', 'slack', 'atlassian', 'trello', 'linear']);
        for (const p of definitions) {
            expect(p.guide.docs).toMatch(/^https:\/\//);
            expect(p).not.toHaveProperty('clientSecret');
            expect(p).not.toHaveProperty('clientId');
            expect(p).not.toHaveProperty('accessToken');
        }
        expect(() => h.svc.providerDefinitions({ sub: 2, roles: [] } as any)).toThrow('administrator');
    });
    it('uses immutable distinct slugs for separate registrations of the same provider code', async () => {
        const h = harness();
        const p = await h.svc.createProvider({...providerBody, slug:'company-google'}, actor);
        const second = await h.svc.createProvider({...providerBody, slug:'personal-google'}, actor);
        expect(p.slug).toBe('company-google');
        expect(second.code).toBe(p.code);
        expect(second.slug).toBe('personal-google');
        await expect(h.svc.createProvider({...providerBody,slug:'company-google'},actor)).rejects.toThrow('Provider slug already exists');
        const c=await h.svc.createConnection({name:'Accounts Gmail',providerId:p.id,ownershipType:'shared'},actor);
        expect(c.slug).toBe('accounts-gmail');
        await expect(h.svc.updateConnection(c.id,{slug:'another-key'},actor)).rejects.toThrow('Invalid or unsupported fields');
        await expect(h.svc.updateConnection(c.id,{name:'Renamed account'},actor)).resolves.toMatchObject({slug:'accounts-gmail',name:'Renamed account'});
    });
    it('uses offline access and PKCE and encrypts all credentials without returning secrets', async () => {
        const h = harness();
        const { p, c, a, state } = await connect(h);
        const enc = new EncryptionService(process.env.APP_ENCRYPTION_KEY);
        const provider = h.table(ExternalConnectionProvider).get(p.id);
        const credential = [...h.table(ExternalConnectionCredential).values()][0];
        expect(enc.decrypt(provider.clientSecret)).toBe('client-secret');
        expect(enc.decrypt(credential.accessToken)).toBe('access-token');
        expect(enc.decrypt(credential.refreshToken)).toBe('refresh-token');
        expect(p).not.toHaveProperty('clientSecret');
        expect(instanceToPlain(credential)).not.toHaveProperty('accessToken');
        const status = await h.svc.status(c.id, actor);
        expect(status).not.toHaveProperty('refreshToken');
        expect(status).toMatchObject({ hasCredential: true, provider: { id: p.id, name: 'Google' } });
        expect(status.provider).not.toHaveProperty('clientSecret');
        expect(status.accessTokenExpiresAt).toBeInstanceOf(Date);
        const parsed = new URL(a.authorizationUrl);
        expect(parsed.searchParams.get('access_type')).toBe('offline');
        expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
        const verifier = (h.oauth.exchange as jest.Mock).mock.calls[0][3];
        expect(parsed.searchParams.get('code_challenge')).toBe(createHash('sha256').update(verifier).digest('base64url'));
        expect(h.table(ExternalConnectionState).size).toBe(0);
        await expect(h.svc.callback('google', state, a.browser, 'auth-code')).rejects.toThrow('Invalid OAuth transaction');
        expect(h.oauth.exchange).toHaveBeenCalledTimes(1);
    });
    it('rejects state from another browser and expired or superseded transactions', async () => {
        const h = harness(); const { c } = await create(h);
        const a = await h.svc.authorize(c.id, actor);
        const state = new URL(a.authorizationUrl).searchParams.get('state')!;
        await expect(h.svc.callback('google', state, 'x'.repeat(43), 'code')).rejects.toThrow('Invalid OAuth transaction');
        h.table(ExternalConnectionState).get(c.id).expiresAt = new Date(0);
        await expect(h.svc.callback('google', state, a.browser, 'code')).rejects.toThrow('Invalid OAuth transaction');
        const b = await h.svc.authorize(c.id, actor);
        await expect(h.svc.callback('google', state, a.browser, 'code')).rejects.toThrow('Invalid OAuth transaction');
        const bs = new URL(b.authorizationUrl).searchParams.get('state')!;
        await expect(h.svc.callback('google', bs, b.browser, undefined, 'access_denied')).resolves.toMatchObject({ status: 'error' });
        expect(h.oauth.exchange).not.toHaveBeenCalled();
        expect(h.table(ExternalConnectionState).size).toBe(0);
    });
    it('serializes operations on the connection and preserves or rotates refresh tokens', async () => {
        const h = harness(); const { c } = await connect(h);
        const enc = new EncryptionService(process.env.APP_ENCRYPTION_KEY);
        await h.svc.refresh(c.id, actor);
        let cred = [...h.table(ExternalConnectionCredential).values()][0];
        expect(enc.decrypt(cred.refreshToken)).toBe('refresh-token');
        expect(enc.decrypt(cred.accessToken)).toBe('next-token');
        (h.oauth.refresh as jest.Mock).mockResolvedValue({ accessToken: 'rotated-access', refreshToken: 'rotated-refresh', expiresIn: 3600 });
        cred.expiresAt = new Date(0);
        await expect(h.svc.test(c.id, actor)).resolves.toMatchObject({ ok: true });
        cred = [...h.table(ExternalConnectionCredential).values()][0];
        expect(enc.decrypt(cred.refreshToken)).toBe('rotated-refresh');
        expect(h.oauth.profile).toHaveBeenLastCalledWith(expect.anything(), 'rotated-access', undefined);
        expect(h.m.findOne).toHaveBeenCalledWith(ExternalConnection, expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
        await expect(h.svc.revoke(c.id, actor)).resolves.toMatchObject({ ok: true, status: 'revoked' });
        expect(h.oauth.revoke).toHaveBeenCalledWith(expect.anything(), 'rotated-refresh', 'client-secret');
        expect(h.table(ExternalConnectionCredential).size).toBe(0);
    });
    it('marks invalid grants expired and permits reconnect without retaining credentials', async () => {
        const h = harness(); const { c } = await connect(h);
        (h.oauth.refresh as jest.Mock).mockRejectedValue(new ExternalOAuthError('invalid_grant'));
        await expect(h.svc.refresh(c.id, actor)).resolves.toMatchObject({ status: 'expired' });
        expect(h.table(ExternalConnectionCredential).size).toBe(0);
        await expect(h.svc.authorize(c.id, actor)).resolves.toHaveProperty('authorizationUrl');
    });
    it('records why OAuth actions failed', async () => {
        const h = harness(); const { c } = await connect(h);
        const last = () => { const rows = [...h.table(ExternalConnectionActivity).values()]; return rows[rows.length - 1]; };
        (h.oauth.profile as jest.Mock).mockRejectedValueOnce(new ExternalOAuthError('invalid_grant'));
        await expect(h.svc.test(c.id, actor)).resolves.toMatchObject({ ok: false, status: 'error' });
        expect(last()).toMatchObject({ eventType: 'test', errorCode: 'CREDENTIAL_REJECTED' });
        (h.oauth.refresh as jest.Mock).mockRejectedValueOnce(new ExternalOAuthError('invalid_grant'));
        await expect(h.svc.refresh(c.id, actor)).resolves.toMatchObject({ ok: false, status: 'expired' });
        expect(last()).toMatchObject({ eventType: 'refresh', errorCode: 'CREDENTIAL_REJECTED', errorMessage: 'Refresh grant expired or revoked; authorise again' });
        const a = await h.svc.authorize(c.id, actor);
        await h.svc.callback('google', new URL(a.authorizationUrl).searchParams.get('state')!, a.browser, undefined, 'access_denied');
        expect(last()).toMatchObject({ eventType: 'authorize', status: 'failed', errorCode: 'CONSENT_INCOMPLETE' });
    });
    it('supports access-only LinkedIn grants, rejects refresh, and reconnects after expiry', async () => {
        const h = harness();
        const p = await h.svc.createProvider({ ...providerBody, name: 'LinkedIn', code: 'linkedin',
            authorizationUrl: 'https://www.linkedin.com/oauth/v2/authorization', tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
            profileUrl: 'https://api.linkedin.com/v2/userinfo', baseUrl: 'https://api.linkedin.com/', scopes: 'openid profile email', revocationUrl: null }, actor);
        const c = await h.svc.createConnection({ name: 'My LinkedIn', providerId: p.id }, actor);
        const linkedin = new ExternalAuthenticationAdapterFactory(new OAuth2AuthenticationAdapter()).get(h.table(ExternalConnectionProvider).get(p.id));
        jest.spyOn(linkedin, 'exchange').mockResolvedValue({ accessToken: 'access-only', expiresIn: 3600 });
        jest.spyOn(linkedin, 'profile').mockResolvedValue({ id: 'linkedin-id', name: 'LinkedIn' });
        const a = await h.svc.authorize(c.id, actor);
        await expect(h.svc.callback('linkedin', new URL(a.authorizationUrl).searchParams.get('state'), a.browser, 'code')).resolves.toMatchObject({ status: 'connected' });
        const cred = [...h.table(ExternalConnectionCredential).values()][0];
        expect(cred.refreshToken).toBeNull();
        expect(await h.svc.status(c.id, actor)).toMatchObject({ canRefresh: false, remoteRevocationSupported: false, hasCredential: true });
        await expect(h.svc.refresh(c.id, actor)).rejects.toThrow('does not support automatic refresh');
        await expect(h.svc.test(c.id, actor)).resolves.toMatchObject({ ok: true });
        cred.expiresAt = new Date(0);
        await expect(h.svc.status(c.id, actor)).resolves.toMatchObject({ status: 'expired' });
        await expect(h.svc.test(c.id, actor)).resolves.toMatchObject({ ok: false, status: 'expired' });
        await expect(h.svc.authorize(c.id, actor)).resolves.toHaveProperty('authorizationUrl');
        expect(h.oauth.refresh).not.toHaveBeenCalled();
    });
    it('does not weaken the existing Google refresh requirement', async () => {
        const h = harness(); const { c } = await create(h);
        (h.oauth.exchange as jest.Mock).mockResolvedValue({ accessToken: 'access-only', expiresIn: 3600 });
        const a = await h.svc.authorize(c.id, actor);
        await expect(h.svc.callback('google', new URL(a.authorizationUrl).searchParams.get('state'), a.browser, 'code')).resolves.toMatchObject({ status: 'error' });
        expect(h.table(ExternalConnectionCredential).size).toBe(0);
    });
    it('rejects other personal owners including admins and prevents non-admin provider management', async () => {
        const h = harness(); const { c } = await connect(h);
        await expect(h.svc.status(c.id, other)).rejects.toThrow('Connection not found');
        await expect(h.svc.refresh(c.id, other)).rejects.toThrow('Connection not found');
        await expect(h.svc.createProvider(providerBody, { sub: 2, roles: [] } as any)).rejects.toThrow('administrator');
        await expect(h.svc.createConnection({ name: 'shared', providerId: 1, ownershipType: 'shared' }, { sub: 2, roles: [] } as any)).rejects.toThrow('administrator');
    });
    it('fails closed without encryption and rejects unapproved destinations', async () => {
        const h = harness();
        delete process.env.APP_ENCRYPTION_KEY;
        await expect(h.svc.createProvider(providerBody, actor)).rejects.toThrow('APP_ENCRYPTION_KEY');
        for (const url of ['http://accounts.google.com', 'https://127.0.0.1', 'https://www.googleapis.com.evil.test', 'https://evil.test', 'https://user@www.googleapis.com']) {
            expect(() => validateExternalOAuthUrl(url)).toThrow();
        }
    });
    it('validates seed models and excludes credential menus, views, and actions', async () => {
        const models = metadata.moduleMetadata.models.filter(m => m.singularName.startsWith('externalConnection'));
        expect(models).toHaveLength(3);
        for (const model of models) {
            const errors = await validate(plainToInstance(CreateModelMetadataDto, model), { forbidUnknownValues: false });
            expect(errors).toEqual([]);
        }
        for (const model of ['externalConnectionProvider', 'externalConnection']) {
            expect(metadata.views.filter(v => v.modelUserKey === model).map(v => v.type).sort()).toEqual(['card', 'form', 'list']);
            const modelActions = metadata.actions.filter(a => a.modelUserKey === model);
            expect(modelActions.filter(a => a.type === 'solid')).toHaveLength(3);
            const customActions = modelActions.filter(a => a.type === 'custom');
            expect(customActions).toHaveLength(3);
            const slug = model === 'externalConnectionProvider' ? 'external-connection-provider' : 'external-connection';
            const prefix = '/admin/core/solid-core/' + slug;
            expect(customActions.map(a => a.customComponent).sort()).toEqual([prefix + '/editor', prefix + '/editor/new', prefix + '/hub']);
            expect(metadata.menus.find(m => m.name === model + '-menu-item')?.actionUserKey).toBe(model + '-custom-hub-action');
            for (const view of metadata.views.filter(v => v.modelUserKey === model && ['list', 'card'].includes(v.type))) {
                expect((view.layout.attrs as any).createAction).toBe(model + '-custom-create-action');
                expect((view.layout.attrs as any).editAction).toBe(model + '-custom-editor-action');
            }
        }
        expect(metadata.actions.some(a => a.modelUserKey === 'externalConnectionCredential')).toBe(false);
        expect(metadata.views.some(v => v.modelUserKey === 'externalConnectionCredential')).toBe(false);
        for (const name of ['accessToken', 'refreshToken']) {
            const column = getMetadataArgsStorage().columns.find(c => c.target === ExternalConnectionCredential && c.propertyName === name);
            expect(column?.options.select).toBe(false);
        }
    });
    it('redacts callback query strings without changing IAM URLs', () => {
        expect(safeExternalConnectionUrl('/api/external-connection/oauth/callback/google?code=secret&state=secret')).toBe('/api/external-connection/oauth/callback/google');
        expect(safeExternalConnectionUrl('/api/iam/google/connect/callback?code=existing')).toBe('/api/iam/google/connect/callback?code=existing');
    });
});

describe('external connection entity schema', () => {
    it('builds the full PostgreSQL metadata and enforces hidden credential columns and unique connection keys', async () => {
        const { DataSource, Table } = require('typeorm');
        const { join } = require('path');
        const ds = new DataSource({ type: 'postgres', entities: [join(__dirname, '../entities/*.entity.ts')] });
        await ds.buildMetadatas();
        const credential = ds.getMetadata(ExternalConnectionCredential);
        const table = Table.create(credential, ds.driver);
        expect(credential.findColumnWithPropertyName('refreshToken').isSelect).toBe(false);
        expect(table.indices.some(i => i.isUnique && i.columnNames.includes('connection_id'))).toBe(true);
        expect(credential.foreignKeys.some(f => f.referencedEntityMetadata.target === ExternalConnection)).toBe(true);
        expect(ds.getMetadata(ExternalConnectionState).primaryColumns.map(c => c.propertyName)).toEqual(['connectionId']);
    });
});

describe('managed model regeneration and migration', () => {
    it('skips code/VAM generation only for these built-in models', async () => {
        const { ModelMetadataService, isManagedExternalConnectionModel } = require('./model-metadata.service');
        const model = { id: 1, singularName: 'externalConnectionCredential', module: { name: 'solid-core' }, fields: [] };
        expect(isManagedExternalConnectionModel(model)).toBe(true);
        expect(isManagedExternalConnectionModel({ ...model, module: { name: 'other-module' } })).toBe(false);
        expect(isManagedExternalConnectionModel({ ...model, singularName: 'user' })).toBe(false);
        const svc = Object.create(ModelMetadataService.prototype);
        svc.findOne = jest.fn().mockResolvedValue(model);
        svc.generateModelCode = jest.fn();
        svc.generateRemoveFieldsCode = jest.fn();
        svc.generateVAMConfig = jest.fn();
        await expect(svc.handleGenerateCode({ modelId: 1 })).resolves.toContain('skipped code generation');
        expect(svc.generateModelCode).not.toHaveBeenCalled();
        expect(svc.generateVAMConfig).not.toHaveBeenCalled();
    });
    it('constructs four migration tables in dependency order with the real TypeORM metadata', async () => {
        const { DataSource } = require('typeorm');
        const { join } = require('path');
        const { SnakeNamingStrategy } = require('typeorm-naming-strategies');
        const { CreateExternalConnections1798329600000 } = require('../migrations/1798329600000-create-external-connections');
        const ds = new DataSource({ type: 'postgres', entities: [join(__dirname, '../entities/*.entity.ts')], namingStrategy: new SnakeNamingStrategy() });
        await ds.buildMetadatas();
        const queryRunner: any = { connection: ds, hasTable: jest.fn().mockResolvedValue(false), createTable: jest.fn() };
        await new CreateExternalConnections1798329600000().up(queryRunner);
        const tables = queryRunner.createTable.mock.calls.map(c => c[0]);
        expect(tables.map(t => t.name)).toEqual(['ss_external_connection_provider', 'ss_external_connection', 'ss_external_connection_credential', 'ss_external_connection_state']);
        expect(tables[2].foreignKeys.some(f => f.referencedTableName === 'ss_external_connection')).toBe(true);
        expect(tables[2].columns.find(c => c.name === 'expires_at').type).toBe('timestamp with time zone');
    });
});
