import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { ActiveUserData } from '../interfaces/active-user-data.interface';
import { ExternalConnectionProvider } from '../entities/external-connection-provider.entity';
import { ExternalConnection } from '../entities/external-connection.entity';
import { ExternalConnectionActivity } from '../entities/external-connection-activity.entity';
import { ExternalConnectionCredential } from '../entities/external-connection-credential.entity';
import { ExternalConnectionState } from '../entities/external-connection-state.entity';
import { ExternalExecutionRequest } from '../adapters/external-execution/contracts';
import { connectionScopesAllow, executionAdapter } from '../adapters/external-execution/policy';
import { sendExternalRequest } from '../adapters/external-execution/transport';
import { externalSlug, providerAllowed, connectionAllowed, resourceSlugs, hasCapability, registerExternalPermissions, currentExternalActor } from '../helpers/external-connection-permissions';
import { EncryptionService } from './encryption.service';
import { ExternalOAuthError, ExternalOAuthTokens, validateExternalOAuthUrl } from '../adapters/external-authentication/oauth2-authentication.adapter';

import { providerDefinitions, providerPolicy, supportedAuthenticationTypes, validateProviderPolicy } from '../adapters/external-authentication/provider-policy';
import { allowsAuthentication, API_KEY, authenticationTypes, connectionMethodActive, ExternalAuthenticationType, isAuthenticationType, OAUTH } from '../adapters/external-authentication/authentication-types';
import { credentialFields, fixedCredentialFields } from '../adapters/external-authentication/credential-fields';
import { ApiKeyAuthenticationAdapter } from '../adapters/external-authentication/api-key-authentication.adapter';
import { ExternalAuthenticationAdapterFactory } from '../factories/external-authentication-adapter.factory';

const STATE_TTL = 10 * 60 * 1000;
const EXPIRY_MARGIN = 30 * 1000;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const matchesHash = (stored: string, value: string) => /^[a-f0-9]{64}$/.test(stored) &&
    timingSafeEqual(Buffer.from(stored, 'hex'), Buffer.from(hash(value), 'hex'));
const random = () => randomBytes(32).toString('base64url');
const statePattern = /^[A-Za-z0-9_-]{43}$/;
export const externalStateCookie = (state: string) => 'solidx_ext_oauth_' + hash(state).slice(0, 32);

function requireActor(user?: ActiveUserData): ActiveUserData {
    if (!user || !Number.isSafeInteger(user.sub) || user.sub <= 0) throw new UnauthorizedException();
    return user;
}
function requireProviderManager(user: ActiveUserData, all = false) {
    requireActor(user);
    const slugs = resourceSlugs(user, 'provider', ['manage']);
    if (all ? slugs !== null : slugs !== null && !slugs.length) throw new ForbiddenException('Provider management requires an administrator or delegated permission');
}
function fields(body: any, allowed: string[]) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !allowed.includes(k))) {
        throw new BadRequestException('Invalid or unsupported fields');
    }
}
function str(value: unknown, max = 255): string {
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new BadRequestException('Invalid text value');
    return value.trim();
}
function optionalUrl(value: unknown) { return value == null || value === '' ? null : validateExternalOAuthUrl(str(value, 2048)).toString(); }
function url(value: unknown) { return validateExternalOAuthUrl(str(value, 2048)).toString(); }
function bool(value: unknown): boolean {
    if (typeof value !== 'boolean') throw new BadRequestException('Invalid boolean value');
    return value;
}
function clientSecret(value: unknown): string {
    // Secrets are opaque; do not trim or return them.
    if (typeof value !== 'string' || !value || value.length > 16384) throw new BadRequestException('Invalid client secret');
    return value;
}
const oauthFields = ['clientId', 'clientSecret', 'authorizationUrl', 'tokenUrl', 'revocationUrl', 'profileUrl', 'scopes'];
/** Methods an administrator allows. Each must be one SolidX can perform for this provider. */
function allowedTypes(value: unknown, code: string): ExternalAuthenticationType[] {
    if (!Array.isArray(value) || !value.length || !value.every(isAuthenticationType)) throw new BadRequestException('Choose at least one supported authentication type');
    if (value.some(type => !supportedAuthenticationTypes(code).includes(type))) throw new BadRequestException('This provider does not support API keys');
    return authenticationTypes.filter(type => value.includes(type));
}
/** Where to get a key and what the provider calls it. */
function apiKeyGuide(code: string) {
    const key = providerPolicy(code)?.apiKey;
    return key ? { label: key.label, guide: key.guide, fields: key.fields ?? [] } : null;
}
const rejectedMessage = (c: ExternalConnection) => c.authenticationType === API_KEY
    ? 'The provider rejected this key; enter a new key' : 'The provider rejected this grant; reconnect to authorise again';
const UNAVAILABLE = 'Provider is unavailable';
/** Why a lifecycle action failed, for the activity log. Only fixed codes and our own messages, never provider text. */
type LifecycleFailure = { errorCode?: string; errorMessage?: string };
function providerFailureCode(e: unknown) {
    return e instanceof ExternalOAuthError && e.reason === 'invalid_grant' ? 'CREDENTIAL_REJECTED'
        : e instanceof ExternalOAuthError && e.reason === 'unknown_site' ? 'SITE_NOT_FOUND' : 'PROVIDER_ERROR';
}
function lifecycleErrorCode(e: unknown) {
    return e instanceof BadRequestException ? (e.message === UNAVAILABLE ? 'PROVIDER_DISABLED' : 'INVALID_REQUEST') : e instanceof ForbiddenException ? 'PERMISSION_DENIED'
        : e instanceof NotFoundException ? 'CONNECTION_NOT_FOUND' : e instanceof ConflictException ? 'CONNECTION_NOT_READY' : 'LIFECYCLE_FAILED';
}
function id(value: unknown): number {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new BadRequestException('Invalid record ID');
    return value;
}
function page(limit: unknown, offset: unknown) {
    const l = limit == null ? 25 : Number(limit), o = offset == null ? 0 : Number(offset);
    if (!Number.isSafeInteger(l) || l < 1 || l > 100 || !Number.isSafeInteger(o) || o < 0) throw new BadRequestException('Invalid pagination');
    return { take: l, skip: o };
}
function paginationMeta(count: number, limit: unknown, offset: unknown) {
    const { take, skip } = page(limit, offset);
    const currentPage = Math.floor(skip / take) + 1, totalPages = Math.ceil(count / take);
    return { totalRecords: count, currentPage, totalPages, perPage: take,
        nextPage: currentPage < totalPages ? currentPage + 1 : null, prevPage: currentPage > 1 ? currentPage - 1 : null };
}
function providerView(p: ExternalConnectionProvider) {
    return { id: p.id, name: p.name, slug: p.slug, code: p.code, description: p.description, authenticationTypes: p.authenticationTypes,
        clientId: p.clientId, authorizationUrl: p.authorizationUrl, tokenUrl: p.tokenUrl, revocationUrl: p.revocationUrl,
        profileUrl: p.profileUrl, baseUrl: p.baseUrl, scopes: p.scopes, isActive: p.isActive };
}
function connectionView(c: ExternalConnection) {
    return { id: c.id, name: c.name, slug: c.slug, providerId: c.providerId, provider: c.provider ? { id: c.provider.id, name: c.provider.name, slug: c.provider.slug, code: c.provider.code } : undefined, authenticationType: c.authenticationType, credentialFields: c.credentialFields ?? null, ownershipType: c.ownershipType, userId: c.userId,
        status: c.status, grantedScopes: c.grantedScopes, externalAccountId: c.externalAccountId,
        externalAccountName: c.externalAccountName, lastConnectedAt: c.lastConnectedAt, lastError: c.lastError };
}

@Injectable()
export class ExternalConnectionService {
    constructor(@InjectDataSource('default') private readonly db: DataSource, private readonly adapters: ExternalAuthenticationAdapterFactory) {}

    private encryption() {
        const secret = process.env.APP_ENCRYPTION_KEY;
        if (!secret) throw new ServiceUnavailableException('APP_ENCRYPTION_KEY required for external connections');
        return new EncryptionService(secret);
    }

    private redirectUri(code: string) {
        let u: URL;
        try { u = new URL(process.env.EXTERNAL_CONNECTION_CALLBACK_BASE_URL || ''); }
        catch { throw new ServiceUnavailableException('Configure EXTERNAL_CONNECTION_CALLBACK_BASE_URL'); }
        const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
        if ((u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) || u.username || u.password || u.search || u.hash) {
            throw new ServiceUnavailableException('Invalid external connection callback configuration');
        }
        return u.toString().replace(/\/$/, '') + '/' + code;
    }

    providerDefinitions(user: ActiveUserData) {
        requireProviderManager(user);
        return Object.values(providerDefinitions);
    }

    callbackUrl(code: string, user: ActiveUserData) {
        requireProviderManager(user);
        if (typeof code !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(code)) throw new BadRequestException('Invalid provider code');
        return { callbackUrl: this.redirectUri(code) };
    }

    async createProvider(body: any, user: ActiveUserData) {
        requireProviderManager(user, true);
        fields(body, ['name', 'slug', 'code', 'description', 'authenticationType', 'authenticationTypes', 'clientId', 'clientSecret', 'authorizationUrl', 'tokenUrl', 'revocationUrl', 'profileUrl', 'baseUrl', 'scopes', 'isActive']);
        const code = str(body.code, 64);
        if (!/^[a-z][a-z0-9-]*$/.test(code)) throw new BadRequestException('Invalid provider code');
        // `authenticationType` is the earlier single-value field.
        if (body.authenticationType !== undefined && (body.authenticationTypes !== undefined || body.authenticationType !== OAUTH)) throw new BadRequestException('Unsupported authentication type');
        const types = allowedTypes(body.authenticationTypes ?? [OAUTH], code), oauth = types.includes(OAUTH);
        if (!oauth && oauthFields.some(k => body[k] !== undefined && body[k] !== null && body[k] !== '')) throw new BadRequestException('OAuth settings are only used when OAuth is allowed');

        const slug = externalSlug(str(body.name), body.slug);
        return this.db.transaction(async m => {
        const repo = m.getRepository(ExternalConnectionProvider);
        if (await repo.existsBy({ slug })) throw new ConflictException('Provider slug already exists');
        const row = repo.create({
            name: str(body.name), slug, code, description: body.description == null ? null : str(body.description, 4096),
            authenticationTypes: types,
            ...(oauth ? { clientId: str(body.clientId, 255), clientSecret: this.encryption().encrypt(clientSecret(body.clientSecret)),
                authorizationUrl: url(body.authorizationUrl), tokenUrl: url(body.tokenUrl), revocationUrl: optionalUrl(body.revocationUrl),
                profileUrl: url(body.profileUrl), scopes: str(body.scopes, 8192) }
                : { clientId: null, clientSecret: null, authorizationUrl: null, tokenUrl: null, revocationUrl: null, profileUrl: null, scopes: null }),
            baseUrl: url(body.baseUrl), isActive: body.isActive === undefined ? true : bool(body.isActive),
            createdBy: user.sub, updatedBy: user.sub,
        });
        if (oauth) validateProviderPolicy(row);
        else if (row.baseUrl !== providerPolicy(code).baseUrl) throw new BadRequestException('Invalid endpoints for this built-in provider');
        await registerExternalPermissions(m, 'provider', slug);
        return providerView(await repo.save(row));
        });
    }

    async listProviders(user: ActiveUserData, limit?: unknown, offset?: unknown) {
        requireProviderManager(user);
        const slugs = resourceSlugs(user, 'provider', ['manage']);
        const [rows, count] = await this.db.getRepository(ExternalConnectionProvider).findAndCount({ ...(slugs === null ? {} : { where: { slug: In(slugs) } }), ...page(limit, offset), order: { id: 'ASC' } });
        return { records: rows.map(providerView), meta: paginationMeta(count, limit, offset) };
    }
    async providerOptions(user: ActiveUserData, limit?: unknown, offset?: unknown) {
        requireActor(user);
        const [rows, count] = await this.db.getRepository(ExternalConnectionProvider).findAndCount({
            where: { isActive: true, ...(resourceSlugs(user, 'provider', ['use']) === null ? {} : { slug: In(resourceSlugs(user, 'provider', ['use'])) }) }, select: { id: true, name: true, slug: true, code: true, authenticationTypes: true },
            ...page(limit, offset), order: { name: 'ASC', id: 'ASC' },
        });
        return { records: rows.map(p => ({ id: p.id, name: p.name, slug: p.slug, code: p.code, authenticationTypes: p.authenticationTypes,
            apiKey: p.authenticationTypes.includes(API_KEY) ? apiKeyGuide(p.code) : null })), meta: paginationMeta(count, limit, offset) };
    }
    async getProvider(providerId: number, user: ActiveUserData) {
        requireProviderManager(user);
        const provider = await this.db.getRepository(ExternalConnectionProvider).findOneBy({ id: providerId });
        if (!provider || !providerAllowed(user, provider, 'manage')) throw new NotFoundException('Provider not found');
        // How many connections would stop if a method were turned off. Counts only: personal connections stay private.
        const repo = this.db.getRepository(ExternalConnection);
        const counts = await Promise.all(authenticationTypes.map(authenticationType => repo.countBy({ providerId: provider.id, authenticationType })));
        return { ...providerView(provider), connectionCounts: Object.fromEntries(authenticationTypes.map((type, i) => [type, counts[i]])) };
    }
    async updateProvider(providerId: number, body: any, user: ActiveUserData) {
        requireProviderManager(user);
        // Endpoint/client identity changes on an existing grant could send credentials to another service.
        fields(body, ['name', 'description', 'isActive', 'clientSecret', 'authenticationTypes']);
        return this.db.transaction(async m => {
            const repo = m.getRepository(ExternalConnectionProvider);
            const p = await repo.findOne({ where: { id: providerId }, lock: { mode: 'pessimistic_write' } });
            if (!p || !providerAllowed(user, p, 'manage')) throw new NotFoundException('Provider not found');
            if (body.name !== undefined) p.name = str(body.name);
            if (body.description !== undefined) p.description = body.description === null ? null : str(body.description, 4096);
            if (body.isActive !== undefined) p.isActive = bool(body.isActive);
            if (body.authenticationTypes !== undefined) {
                const types = allowedTypes(body.authenticationTypes, p.code);
                if (types.includes(OAUTH) && !p.clientId) throw new BadRequestException('Create a separate provider to use OAuth');
                p.authenticationTypes = types;
            }
            if (body.clientSecret !== undefined) {
                if (!p.clientId) throw new BadRequestException('This provider has no OAuth client');
                p.clientSecret = this.encryption().encrypt(clientSecret(body.clientSecret));
            }
            p.updatedBy = user.sub;
            return providerView(await repo.save(p));
        });
    }

    async createConnection(body: any, user: ActiveUserData) {
        requireActor(user);
        fields(body, ['name', 'slug', 'providerId', 'ownershipType', 'authenticationType']);
        const ownership = body.ownershipType ?? 'personal';
        if (ownership !== 'personal' && ownership !== 'shared') throw new BadRequestException('Invalid ownership type');
        if (ownership === 'shared' && !hasCapability(user, 'shared:create')) throw new ForbiddenException('Shared connection creation requires an administrator or delegated permission');
        const providerId = id(body.providerId);
        return this.db.transaction(async m => {
            const p = await m.findOne(ExternalConnectionProvider, { where: { id: providerId }, lock: { mode: 'pessimistic_write' } });
            if (!p?.isActive || !providerAllowed(user, p, 'use')) throw new ForbiddenException('Provider is unavailable');
            // With one method there is nothing to choose, so earlier callers keep working.
            const type = body.authenticationType ?? (p.authenticationTypes.length === 1 ? p.authenticationTypes[0] : undefined);
            if (type === undefined) throw new BadRequestException('Choose an authentication type');
            if (!allowsAuthentication(p, type)) throw new BadRequestException('This provider does not allow that authentication type');
            const slug = externalSlug(str(body.name), body.slug);
            if (await m.getRepository(ExternalConnection).existsBy({ slug })) throw new ConflictException('Connection slug already exists');
            await registerExternalPermissions(m, 'connection', slug);
            const row = m.create(ExternalConnection, { name: str(body.name), slug, providerId, authenticationType: type, ownershipType: ownership,
                userId: ownership === 'personal' ? user.sub : null, status: 'pending', createdBy: user.sub, updatedBy: user.sub });
            return connectionView(await m.save(row));
        });
    }
    async listConnections(user: ActiveUserData, limit?: unknown, offset?: unknown) {
        requireActor(user);
        const personal = { ownershipType: 'personal' as const, userId: user.sub };
        const slugs = resourceSlugs(user, 'connection', ['manage']);
        const where = [personal, { ownershipType: 'shared' as const, ...(slugs === null ? {} : { slug: In(slugs) }) }];
        const [rows, count] = await this.db.getRepository(ExternalConnection).findAndCount({ where, relations: ['provider'], ...page(limit, offset), order: { id: 'ASC' } });
        // Only read credential metadata for the already-authorized page, not access tokens.
        const credentials = rows.length ? await this.db.getRepository(ExternalConnectionCredential).find({
            where: { connectionId: In(rows.map(c => c.id)) },
            select: { connectionId: true, expiresAt: true, refreshToken: true },
        }) : [];
        const byConnection = new Map(credentials.map(c => [c.connectionId, c]));
        return { records: rows.map(c => this.connectionCapabilities(c, byConnection.get(c.id), c.provider)), meta: paginationMeta(count, limit, offset) };
    }
    private connectionCapabilities(c: ExternalConnection, credential: ExternalConnectionCredential | undefined | null, p?: ExternalConnectionProvider) {
        const expired = credential?.expiresAt && credential.expiresAt.getTime() <= Date.now() && !credential.refreshToken;
        return { ...connectionView(c), ...(expired ? { status: 'expired' } : {}), hasCredential: Boolean(credential),
            canRefresh: Boolean(credential?.refreshToken && p?.isActive), providerActive: Boolean(p && connectionMethodActive(p, c)),
            remoteRevocationSupported: Boolean(c.authenticationType === OAUTH && p?.revocationUrl), accessTokenExpiresAt: credential?.expiresAt ?? null,
            apiKey: c.authenticationType === API_KEY && p ? apiKeyGuide(p.code) : null };
    }
    async status(connectionId: number, user: ActiveUserData) {
        const c = await this.connection(this.db.manager, connectionId, user);
        const credential = await this.db.getRepository(ExternalConnectionCredential).createQueryBuilder('credential')
            .addSelect('credential.refreshToken').where('credential.connectionId = :id', { id: c.id }).getOne();
        const p = await this.db.getRepository(ExternalConnectionProvider).findOneBy({ id: c.providerId });
        if (p) c.provider = p;
        return this.connectionCapabilities(c, credential, p);
    }
    async updateConnection(connectionId: number, body: any, user: ActiveUserData) {
        fields(body, ['name']);
        await this.db.transaction(async m => {
            const c = await this.connection(m, connectionId, user, true);
            if (body.name !== undefined) c.name = str(body.name);
            await m.save(c);
        });
        return this.status(connectionId, user);
    }

    private async connection(m: EntityManager, connectionId: number, user: ActiveUserData, lock = false) {
        requireActor(user);
        const row = await m.findOne(ExternalConnection, { where: { id: connectionId }, ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}) });
        if (!row || !connectionAllowed(user, row, 'manage')) throw new NotFoundException('Connection not found');
        return row;
    }
    private async provider(m: EntityManager, providerId: number, active = true) {
        const p = await m.getRepository(ExternalConnectionProvider).createQueryBuilder('provider').addSelect('provider.clientSecret')
            .where('provider.id = :id', { id: providerId }).setLock('pessimistic_write').getOne();
        if (!p || (active && !p.isActive)) throw new BadRequestException(UNAVAILABLE);
        return p;
    }
    /** The connection's own method, which its provider must still allow. */
    private requireMethod(p: ExternalConnectionProvider, c: ExternalConnection, type?: ExternalAuthenticationType) {
        if (type && c.authenticationType !== type) throw new BadRequestException(type === OAUTH ? 'This connection uses an API key' : 'This connection uses OAuth sign-in');
        if (!connectionMethodActive(p, c)) throw new BadRequestException(UNAVAILABLE);
    }
    private credential(m: EntityManager, connectionId: number) {
        return m.getRepository(ExternalConnectionCredential).createQueryBuilder('credential')
            .addSelect(['credential.accessToken', 'credential.refreshToken'])
            .where('credential.connectionId = :id', { id: connectionId }).getOne();
    }
    private async saveTokens(m: EntityManager, c: ExternalConnection, tokens: ExternalOAuthTokens, existing?: ExternalConnectionCredential) {
        const enc = this.encryption();
        const credential = existing || m.create(ExternalConnectionCredential, { connectionId: c.id });
        credential.accessToken = enc.encrypt(tokens.accessToken);
        if (tokens.refreshToken) credential.refreshToken = enc.encrypt(tokens.refreshToken);
        else if (!existing) credential.refreshToken = null;
        credential.tokenType = 'Bearer';
        credential.expiresAt = tokens.expiresIn === null ? null : new Date(Date.now() + tokens.expiresIn * 1000);
        await m.save(credential);
        c.grantedScopes = tokens.scopes ?? c.grantedScopes;
        c.status = 'connected';
        c.lastError = null;
        await m.save(c);
    }

    private async traceLifecycle<T>(connectionId: number, user: ActiveUserData, eventType: string, work: (failure: LifecycleFailure) => Promise<T>): Promise<T> {
        const c = await this.connection(this.db.manager, connectionId, user);
        const p = await this.db.manager.findOne(ExternalConnectionProvider, {where:{id:c.providerId}});
        const repo = this.db.getRepository(ExternalConnectionActivity);
        const activity = repo.create({executionId:randomUUID(),connectionId:c.id,connectionSlug:c.slug,providerId:c.providerId,providerSlug:p?.slug,
            actorUserId:user.sub,apiKeyId:user.apiKeyId??user.portalApiKeyId??null,source:'api',eventType,status:'started',startedAt:new Date()});
        await repo.save(activity);
        const failure: LifecycleFailure = {};
        try {
            const result = await work(failure);
            const failed = (result as any)?.ok === false;
            activity.status = failed ? 'failed' : 'success';
            if (failed) Object.assign(activity, { errorCode: failure.errorCode ?? 'LIFECYCLE_FAILED', errorMessage: (result as any).lastError ?? null });
            return result;
        } catch (error) {
            activity.status = 'failed';activity.errorCode = failure.errorCode ?? lifecycleErrorCode(error);
            // Our own exceptions carry fixed text. Anything else could contain a secret or a provider response.
            activity.errorMessage = error instanceof HttpException ? error.message.slice(0, 255) : null;
            throw error;
        } finally {
            activity.completedAt=new Date();activity.durationMs=activity.completedAt.getTime()-activity.startedAt.getTime();
            await repo.save(activity);
        }
    }

    async authorize(connectionId: number, user: ActiveUserData) {
        return this.traceLifecycle(connectionId,user,'authorize',()=>this.authorizeInternal(connectionId,user));
    }
    private async authorizeInternal(connectionId: number, user: ActiveUserData) {
        return this.db.transaction(async m => {
            const c = await this.connection(m, connectionId, user, true);
            const p = await this.provider(m, c.providerId);
            if (!providerAllowed(user, p, 'use')) throw new ForbiddenException('Provider use permission required');
            this.requireMethod(p, c, OAUTH);
            const existing = await this.credential(m, c.id);
            if (existing) {
                if (existing.refreshToken || (existing.expiresAt && existing.expiresAt.getTime() > Date.now() && c.status !== 'error') || (!existing.expiresAt && c.status !== 'error')) throw new ConflictException('Revoke the existing grant before authorising another account');
                await m.delete(ExternalConnectionCredential, { connectionId: c.id });
            }
            const redirectUri = this.redirectUri(p.code), state = random(), verifier = random(), browser = random();
            const authorizationUrl = this.adapters.get(p).authorizationUrl(p, redirectUri, state, createHash('sha256').update(verifier).digest('base64url'));
            await m.delete(ExternalConnectionState, { connectionId: c.id });
            await m.save(m.create(ExternalConnectionState, { connectionId: c.id, userId: user.sub,
                stateHash: hash(state), browserHash: hash(browser), verifier: this.encryption().encrypt(verifier),
                redirectUri, expiresAt: new Date(Date.now() + STATE_TTL) }));
            c.status = 'pending'; c.lastError = null;
            await m.save(c);
            return { authorizationUrl, cookieName: externalStateCookie(state), browser, redirectUri, expiresIn: STATE_TTL };
        });
    }

    async setCredential(connectionId: number, body: any, user: ActiveUserData) {
        return this.traceLifecycle(connectionId,user,'set_credential',failure=>this.setCredentialInternal(connectionId,body,user,failure));
    }
    /** Checks the key with the provider first, so a rejected key is never stored and never replaces a working one. */
    private async setCredentialInternal(connectionId: number, body: any, user: ActiveUserData, failure: LifecycleFailure) {
        fields(body, ['secret', 'expiresAt', 'fields']);
        const secret = ApiKeyAuthenticationAdapter.validateSecret(body.secret);
        const expiresAt = body.expiresAt == null ? null : new Date(typeof body.expiresAt === 'string' ? body.expiresAt : NaN);
        if (expiresAt && !(expiresAt.getTime() > Date.now())) throw new BadRequestException('Key expiry must be a date in the future');
        return this.db.transaction(async m => {
            const c = await this.connection(m, connectionId, user, true);
            const p = await this.provider(m, c.providerId);
            if (!providerAllowed(user, p, 'use')) throw new ForbiddenException('Provider use permission required');
            this.requireMethod(p, c, API_KEY);
            const existing = await this.credential(m, c.id);
            const values = credentialFields(providerPolicy(p.code).apiKey, body.fields, c.credentialFields);
            let account: { id: string; name: string };
            try { account = await this.adapters.credential(p, c).profile(p, secret, values); }
            catch (e) {
                failure.errorCode = providerFailureCode(e);
                if (failure.errorCode === 'CREDENTIAL_REJECTED') throw new BadRequestException('The provider did not accept this key');
                if (failure.errorCode === 'SITE_NOT_FOUND') throw new BadRequestException('No supported site was found at this address');
                throw new ServiceUnavailableException('The provider could not check this key; try again');
            }
            // Tools rely on whose access this is, so replacing a key must not change the account.
            if (existing && c.externalAccountId !== account.id) failure.errorCode = 'ACCOUNT_MISMATCH';
            if (failure.errorCode) throw new ConflictException('This key belongs to a different external account; disconnect first');
            const credential = existing || m.create(ExternalConnectionCredential, { connectionId: c.id });
            Object.assign(credential, { accessToken: this.encryption().encrypt(secret), refreshToken: null, tokenType: 'ApiKey', expiresAt });
            await m.save(credential);
            // The provider decides what the key may do; SolidX cannot see it, so no scopes are recorded.
            Object.assign(c, { status: 'connected', lastError: null, grantedScopes: null, credentialFields: values, lastConnectedAt: new Date(),
                externalAccountId: account.id, externalAccountName: account.name });
            await m.save(c);
            return { ok: true, ...connectionView(c) };
        });
    }

    async callback(providerCode: string, state: string, browser: string, code?: string, error?: string) {
        if (!statePattern.test(state || '') || !statePattern.test(browser || '')) throw new UnauthorizedException('Invalid OAuth transaction');
        const stateHash = hash(state);
        const pending = await this.db.getRepository(ExternalConnectionState).findOneBy({ stateHash });
        if (!pending) throw new UnauthorizedException('Invalid OAuth transaction');
        // Callback, revoke and refresh serialize on the same connection across API instances.
        return this.db.transaction(async m => {
            const c = await m.findOne(ExternalConnection, { where: { id: pending.connectionId }, lock: { mode: 'pessimistic_write' } });
            if (!c) throw new UnauthorizedException('Invalid OAuth transaction');
            const tx = await m.getRepository(ExternalConnectionState).createQueryBuilder('tx').addSelect('tx.verifier')
                .where('tx.connectionId = :id AND tx.stateHash = :hash', { id: c.id, hash: stateHash }).getOne();
            if (!tx || tx.expiresAt.getTime() <= Date.now() || !matchesHash(tx.browserHash, browser)) throw new UnauthorizedException('Invalid OAuth transaction');
            const p = await this.provider(m, c.providerId);
            if (p.code !== providerCode || tx.redirectUri !== this.redirectUri(p.code)) throw new UnauthorizedException('Invalid OAuth transaction');
            const user = await currentExternalActor(m, tx.userId);
            if (!user.permissions.includes('ExternalConnectionController.authorize') || !connectionAllowed(user, c, 'manage') || !providerAllowed(user, p, 'use') ||
                c.authenticationType !== OAUTH || !connectionMethodActive(p, c)) {
                throw new UnauthorizedException('Invalid OAuth transaction');
            }
            const activity = m.create(ExternalConnectionActivity,{executionId:randomUUID(),connectionId:c.id,connectionSlug:c.slug,providerId:p.id,providerSlug:p.slug,
                actorUserId:user.sub,source:'api',eventType:'authorize',status:'started',startedAt:new Date()});
            const finish = async (status:string, errorCode:string|null=null) => {
                activity.status=status;activity.errorCode=errorCode;activity.errorMessage=errorCode?c.lastError:null;activity.completedAt=new Date();activity.durationMs=activity.completedAt.getTime()-activity.startedAt.getTime();
                await m.save(activity);
            };
            // Retire state even when consent is denied or the remote exchange fails.
            await m.delete(ExternalConnectionState, { connectionId: c.id });
            if (error || typeof code !== 'string' || !code || code.length > 8192) {
                c.status = 'error'; c.lastError = 'Authorisation declined or incomplete';
                await m.save(c);
                await finish('failed','CONSENT_INCOMPLETE');
                return { connectionId: c.id, status: c.status };
            }
            let tokens: ExternalOAuthTokens, profile: { id: string; name: string };
            try {
                const enc = this.encryption();
                tokens = await this.adapters.get(p).exchange(p, enc.decrypt(p.clientSecret), code, enc.decrypt(tx.verifier), tx.redirectUri);
                if (this.adapters.get(p).capabilities.refresh === 'required' && !tokens.refreshToken) throw new ExternalOAuthError('invalid_response');
                profile = await this.adapters.get(p).profile(p, tokens.accessToken);
            } catch (e) {
                c.status = 'error'; c.lastError = 'External authorisation failed; reconnect to retry';
                await m.save(c);
                await finish('failed',providerFailureCode(e));
                return { connectionId: c.id, status: c.status };
            }
            c.externalAccountId = profile.id; c.externalAccountName = profile.name;
            c.grantedScopes = tokens.scopes ?? p.scopes; c.lastConnectedAt = new Date();
            await this.saveTokens(m, c, tokens);
            await finish('success');
            return { connectionId: c.id, status: c.status };
        });
    }

    /** Internal execution boundary: purpose-checked short-lived credential, never exposed by a controller. */
    async executeWithCredential(request: ExternalExecutionRequest, actorId: number, executionId: string, force = false) {
        const connectionId = request.connectionId;
        const check = (c: ExternalConnection, p: ExternalConnectionProvider, user: ActiveUserData) => {
            if (!user.permissions.includes('ExternalConnectionExecutionController.execute')) throw new ForbiddenException('PERMISSION_DENIED');
            if (!connectionMethodActive(p, c)) throw new ConflictException('PROVIDER_DISABLED');
            if (!providerAllowed(user, p, 'use')) throw new ForbiddenException('PERMISSION_DENIED');
            const adapter = executionAdapter(p.code), resolved = adapter.resolve(request, c);
            if (!connectionAllowed(user, c, 'consume:' + resolved.operation.access as 'consume:read' | 'consume:write')) throw new NotFoundException('Connection not found');
            if (!connectionScopesAllow(adapter, resolved.operation, c)) throw new ForbiddenException('INSUFFICIENT_SCOPE');
            if (force && resolved.operation.access !== 'read') throw new ForbiddenException('OPERATION_NOT_ALLOWED');
            return resolved;
        };
        const prepared = await this.db.transaction(async m => {
            const user = await currentExternalActor(m, actorId);
            const c = await m.findOne(ExternalConnection, { where: { id: connectionId }, lock: { mode: 'pessimistic_write' } });
            if (!c) throw new NotFoundException('Connection not found');
            const p = await this.provider(m, c.providerId);
            const resolved = check(c, p, user);
            const audit = await m.findOne(ExternalConnectionActivity, { where: { executionId, actorUserId: actorId, connectionId, status: 'started', operation: resolved.operation.name } });
            if (!audit) throw new ForbiddenException('PERMISSION_DENIED');
            const cred = await this.credential(m, c.id);
            if (!cred || !['connected', 'expired', 'error'].includes(c.status)) return null;
            if (force && !cred.refreshToken) return null;
            // Already rejected by the provider, and there is nothing to refresh it with.
            if (c.status === 'expired' && !cred.refreshToken) return null;
            const refreshed = force || !!(cred.refreshToken && cred.expiresAt && cred.expiresAt.getTime() <= Date.now() + EXPIRY_MARGIN);
            if (!await this.refreshIfNeeded(m, c, p, cred, force)) return null;
            check(c, p, user);
            return { token: this.encryption().decrypt(cred.accessToken), refreshed, refreshable: !!cred.refreshToken, credentialId: cred.id, encrypted: cred.accessToken };
        });
        if (!prepared) throw new ConflictException('REAUTHORIZATION_REQUIRED');
        // Re-check current access and grant immediately before leaving Core. An in-flight request cannot be recalled.
        const user = await currentExternalActor(this.db.manager, actorId);
        const c = await this.db.manager.findOne(ExternalConnection, { where: { id: connectionId } });
        if (!c || c.status !== 'connected') throw new ConflictException('CONNECTION_NOT_READY');
        const p = await this.db.manager.findOne(ExternalConnectionProvider, { where: { id: c.providerId } });
        if (!p?.isActive) throw new ConflictException('PROVIDER_DISABLED');
        const resolved = check(c, p, user);
        const current = await this.credential(this.db.manager, c.id);
        if (!current || current.id !== prepared.credentialId || current.accessToken !== prepared.encrypted) throw new ConflictException('CONNECTION_NOT_READY');
        const authentication = this.adapters.credential(p, c).headers(prepared.token, c.credentialFields);
        const response = await sendExternalRequest(resolved, authentication);
        // Never expose transport config, request objects or credential-bearing response headers.
        const data = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
        // The header may carry the token in another form, such as Basic authentication.
        if ([prepared.token, ...Object.values(authentication).map(v => v.split(' ').pop())].some(v => data?.includes(v))) throw new ConflictException('PROVIDER_ERROR');
        const status = executionAdapter(p.code).statusOf({ status: response.status, headers: response.headers ?? {}, body: data });
        const rejected = status === 401 && !prepared.refreshable;
        if (rejected) await this.markRejected(connectionId, prepared.credentialId, prepared.encrypted);
        return { status, data, refreshed: prepared.refreshed, rejected,
            retryAfter: response.headers?.['retry-after'], contentType: response.headers?.['content-type'] };
    }

    /** The provider refused a credential that cannot be refreshed. Skipped if it was replaced or disconnected meanwhile. */
    private async markRejected(connectionId: number, credentialId: number, encrypted: string) {
        await this.db.transaction(async m => {
            const c = await m.findOne(ExternalConnection, { where: { id: connectionId }, lock: { mode: 'pessimistic_write' } });
            const cred = c?.status === 'connected' ? await this.credential(m, connectionId) : null;
            if (!cred || cred.id !== credentialId || cred.accessToken !== encrypted) return;
            c.status = 'expired'; c.lastError = rejectedMessage(c);
            await m.save(c);
        });
    }

    async refresh(connectionId: number, user: ActiveUserData) {
        return this.traceLifecycle(connectionId,user,'refresh',failure=>this.refreshInternal(connectionId,user,failure));
    }
    private async refreshInternal(connectionId: number, user: ActiveUserData, failure: LifecycleFailure) {
        return this.db.transaction(async m => {
            const c = await this.connection(m, connectionId, user, true);
            const p = await this.provider(m, c.providerId);
            if (c.authenticationType !== OAUTH) throw new BadRequestException('API keys cannot be refreshed; replace the key instead');
            this.requireMethod(p, c);
            const cred = await this.credential(m, c.id);
            if (!cred || c.status === 'revoked') throw new ConflictException('No active grant');
            if (!cred.refreshToken) throw new ConflictException('This grant does not support automatic refresh; reconnect instead');
            const ok = await this.refreshIfNeeded(m, c, p, cred, true, failure);
            return { ok, ...connectionView(c) };
        });
    }
    private async refreshIfNeeded(m: EntityManager, c: ExternalConnection, p: ExternalConnectionProvider, cred: ExternalConnectionCredential, force: boolean, failure: LifecycleFailure = {}) {
        if (!force && (!cred.expiresAt || cred.expiresAt.getTime() > Date.now() + (cred.refreshToken ? EXPIRY_MARGIN : 0))) return true;
        if (!cred.refreshToken) {
            failure.errorCode = 'CREDENTIAL_EXPIRED';
            c.status = 'expired'; c.lastError = c.authenticationType === API_KEY ? 'Key expired; enter a new key' : 'Access token expired; reconnect to authorise again';
            await m.save(c);
            return false;
        }
        let tokens: ExternalOAuthTokens;
        try {
            const enc = this.encryption();
            tokens = await this.adapters.get(p).refresh(p, enc.decrypt(p.clientSecret), enc.decrypt(cred.refreshToken));
        } catch (e) {
            failure.errorCode = providerFailureCode(e);
            // Invalid grant requires reauthorisation. Remove unusable secrets transactionally.
            if (e instanceof ExternalOAuthError && e.reason === 'invalid_grant') {
                await m.delete(ExternalConnectionCredential, { connectionId: c.id });
                c.status = 'expired'; c.lastError = 'Refresh grant expired or revoked; authorise again';
            } else {
                c.status = 'error'; c.lastError = 'Unable to refresh connection; retry';
            }
            await m.save(c);
            return false;
        }
        await this.saveTokens(m, c, tokens, cred);
        return true;
    }

    async test(connectionId: number, user: ActiveUserData) {
        return this.traceLifecycle(connectionId,user,'test',failure=>this.testInternal(connectionId,user,failure));
    }
    private async testInternal(connectionId: number, user: ActiveUserData, failure: LifecycleFailure) {
        return this.db.transaction(async m => {
            const c = await this.connection(m, connectionId, user, true);
            const p = await this.provider(m, c.providerId);
            this.requireMethod(p, c);
            const cred = await this.credential(m, c.id);
            if (!cred || c.status === 'revoked') throw new ConflictException('No active grant');
            if (!await this.refreshIfNeeded(m, c, p, cred, false, failure)) return { ok: false, ...connectionView(c) };
            try {
                const adapter = this.adapters.credential(p, c), secret = this.encryption().decrypt(cred.accessToken);
                const profile = await adapter.profile(p, secret, c.credentialFields);
                if (profile.id !== c.externalAccountId) { failure.errorCode = 'ACCOUNT_MISMATCH'; throw new ExternalOAuthError('invalid_response'); }
                c.status = 'connected'; c.lastError = null;
                await m.save(c);
                const resources = await adapter.resources(p, secret);
                return { ok: true, ...connectionView(c), resources };
            } catch (e) {
                failure.errorCode ??= providerFailureCode(e);
                const rejected = failure.errorCode === 'CREDENTIAL_REJECTED';
                c.status = rejected && !cred.refreshToken ? 'expired' : 'error'; c.lastError = rejected ? rejectedMessage(c) : 'External connection test failed';
                await m.save(c);
                return { ok: false, ...connectionView(c) };
            }
        });
    }

    async revoke(connectionId: number, user: ActiveUserData) {
        return this.traceLifecycle(connectionId,user,'revoke',failure=>this.revokeInternal(connectionId,user,failure));
    }
    private async revokeInternal(connectionId: number, user: ActiveUserData, failure: LifecycleFailure) {
        return this.db.transaction(async m => {
            const c = await this.connection(m, connectionId, user, true);
            const p = await this.provider(m, c.providerId, false);
            const cred = await this.credential(m, c.id);
            // An API key must never be sent to an OAuth endpoint; the user deletes it at the provider.
            const remote = Boolean(cred && c.authenticationType === OAUTH && p.revocationUrl);
            if (remote) {
                try {
                    const token = this.encryption().decrypt(cred.refreshToken || cred.accessToken);
                    await this.adapters.get(p).revoke(p, token, this.encryption().decrypt(p.clientSecret));
                }
                catch (e) {
                    failure.errorCode = providerFailureCode(e);
                    c.lastError = 'Remote revocation failed; retry';
                    await m.save(c);
                    return { ok: false, ...connectionView(c) };
                }
            }
            await m.delete(ExternalConnectionCredential, { connectionId: c.id });
            await m.delete(ExternalConnectionState, { connectionId: c.id });
            c.status = 'revoked'; c.lastError = null; c.grantedScopes = null;
            c.externalAccountId = null; c.externalAccountName = null;
            c.credentialFields = fixedCredentialFields(providerPolicy(p.code)?.apiKey, c.credentialFields);
            await m.save(c);
            return { ok: true, remoteRevoked: remote, ...connectionView(c) };
        });
    }
}
