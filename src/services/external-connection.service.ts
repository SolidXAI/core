import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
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
import { executionAdapter } from '../adapters/external-execution/policy';
import { sendExternalRequest } from '../adapters/external-execution/transport';
import { externalSlug, providerAllowed, connectionAllowed, resourceSlugs, hasCapability, registerExternalPermissions, currentExternalActor } from '../helpers/external-connection-permissions';
import { EncryptionService } from './encryption.service';
import { ExternalOAuthError, ExternalOAuthTokens, validateExternalOAuthUrl } from '../adapters/external-authentication/oauth2-authentication.adapter';

import { providerDefinitions, validateProviderPolicy } from '../adapters/external-authentication/provider-policy';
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
    return { id: p.id, name: p.name, slug: p.slug, code: p.code, description: p.description, authenticationType: p.authenticationType,
        clientId: p.clientId, authorizationUrl: p.authorizationUrl, tokenUrl: p.tokenUrl, revocationUrl: p.revocationUrl,
        profileUrl: p.profileUrl, baseUrl: p.baseUrl, scopes: p.scopes, isActive: p.isActive };
}
function connectionView(c: ExternalConnection) {
    return { id: c.id, name: c.name, slug: c.slug, providerId: c.providerId, provider: c.provider ? { id: c.provider.id, name: c.provider.name, slug: c.provider.slug, code: c.provider.code } : undefined, ownershipType: c.ownershipType, userId: c.userId,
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
        fields(body, ['name', 'slug', 'code', 'description', 'authenticationType', 'clientId', 'clientSecret', 'authorizationUrl', 'tokenUrl', 'revocationUrl', 'profileUrl', 'baseUrl', 'scopes', 'isActive']);
        const code = str(body.code, 64);
        if (!/^[a-z][a-z0-9-]*$/.test(code)) throw new BadRequestException('Invalid provider code');
        if (body.authenticationType !== undefined && body.authenticationType !== 'oauth2_authorization_code') throw new BadRequestException('Unsupported authentication type');
        const scopes = str(body.scopes, 8192);

        const slug = externalSlug(str(body.name), body.slug);
        return this.db.transaction(async m => {
        const repo = m.getRepository(ExternalConnectionProvider);
        if (await repo.existsBy({ slug })) throw new ConflictException('Provider slug already exists');
        // Secrets are opaque; do not trim or return them.
        if (typeof body.clientSecret !== 'string' || !body.clientSecret || body.clientSecret.length > 16384) throw new BadRequestException('Invalid client secret');
        const row = repo.create({
            name: str(body.name), slug, code, description: body.description == null ? null : str(body.description, 4096),
            authenticationType: 'oauth2_authorization_code', clientId: str(body.clientId, 255),
            clientSecret: this.encryption().encrypt(body.clientSecret), authorizationUrl: url(body.authorizationUrl),
            tokenUrl: url(body.tokenUrl), revocationUrl: optionalUrl(body.revocationUrl), profileUrl: url(body.profileUrl),
            baseUrl: url(body.baseUrl), scopes, isActive: body.isActive === undefined ? true : bool(body.isActive),
            createdBy: user.sub, updatedBy: user.sub,
        });
        validateProviderPolicy(row);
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
            where: { isActive: true, ...(resourceSlugs(user, 'provider', ['use']) === null ? {} : { slug: In(resourceSlugs(user, 'provider', ['use'])) }) }, select: { id: true, name: true, slug: true, code: true },
            ...page(limit, offset), order: { name: 'ASC', id: 'ASC' },
        });
        return { records: rows.map(p => ({ id: p.id, name: p.name, slug: p.slug, code: p.code })), meta: paginationMeta(count, limit, offset) };
    }
    async getProvider(providerId: number, user: ActiveUserData) {
        requireProviderManager(user);
        const provider = await this.db.getRepository(ExternalConnectionProvider).findOneBy({ id: providerId });
        if (!provider || !providerAllowed(user, provider, 'manage')) throw new NotFoundException('Provider not found');
        return providerView(provider);
    }
    async updateProvider(providerId: number, body: any, user: ActiveUserData) {
        requireProviderManager(user);
        // Endpoint/client identity changes on an existing grant could send credentials to another service.
        fields(body, ['name', 'description', 'isActive', 'clientSecret']);
        return this.db.transaction(async m => {
            const repo = m.getRepository(ExternalConnectionProvider);
            const p = await repo.findOne({ where: { id: providerId }, lock: { mode: 'pessimistic_write' } });
            if (!p || !providerAllowed(user, p, 'manage')) throw new NotFoundException('Provider not found');
            if (body.name !== undefined) p.name = str(body.name);
            if (body.description !== undefined) p.description = body.description === null ? null : str(body.description, 4096);
            if (body.isActive !== undefined) p.isActive = bool(body.isActive);
            if (body.clientSecret !== undefined) {
                if (typeof body.clientSecret !== 'string' || !body.clientSecret || body.clientSecret.length > 16384) throw new BadRequestException('Invalid client secret');
                p.clientSecret = this.encryption().encrypt(body.clientSecret);
            }
            p.updatedBy = user.sub;
            return providerView(await repo.save(p));
        });
    }

    async createConnection(body: any, user: ActiveUserData) {
        requireActor(user);
        fields(body, ['name', 'slug', 'providerId', 'ownershipType']);
        const ownership = body.ownershipType ?? 'personal';
        if (ownership !== 'personal' && ownership !== 'shared') throw new BadRequestException('Invalid ownership type');
        if (ownership === 'shared' && !hasCapability(user, 'shared:create')) throw new ForbiddenException('Shared connection creation requires an administrator or delegated permission');
        const providerId = id(body.providerId);
        return this.db.transaction(async m => {
            const p = await m.findOne(ExternalConnectionProvider, { where: { id: providerId }, lock: { mode: 'pessimistic_write' } });
            if (!p?.isActive || !providerAllowed(user, p, 'use')) throw new ForbiddenException('Provider is unavailable');
            const slug = externalSlug(str(body.name), body.slug);
            if (await m.getRepository(ExternalConnection).existsBy({ slug })) throw new ConflictException('Connection slug already exists');
            await registerExternalPermissions(m, 'connection', slug);
            const row = m.create(ExternalConnection, { name: str(body.name), slug, providerId, ownershipType: ownership,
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
            canRefresh: Boolean(credential?.refreshToken && p?.isActive), providerActive: Boolean(p?.isActive),
            remoteRevocationSupported: Boolean(p?.revocationUrl), accessTokenExpiresAt: credential?.expiresAt ?? null };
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
        if (!p || (active && !p.isActive)) throw new BadRequestException('Provider is unavailable');
        return p;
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

    private async traceLifecycle<T>(connectionId: number, user: ActiveUserData, eventType: string, work: () => Promise<T>): Promise<T> {
        const c = await this.connection(this.db.manager, connectionId, user);
        const p = await this.db.manager.findOne(ExternalConnectionProvider, {where:{id:c.providerId}});
        const repo = this.db.getRepository(ExternalConnectionActivity);
        const activity = repo.create({executionId:randomUUID(),connectionId:c.id,connectionSlug:c.slug,providerId:c.providerId,providerSlug:p?.slug,
            actorUserId:user.sub,apiKeyId:user.apiKeyId??user.portalApiKeyId??null,source:'api',eventType,status:'started',startedAt:new Date()});
        await repo.save(activity);
        try {
            const result = await work();
            activity.status = (result as any)?.ok === false ? 'failed' : 'success';
            return result;
        } catch (error) {
            activity.status = 'failed';activity.errorCode='LIFECYCLE_FAILED';throw error;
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
            if (!user.permissions.includes('ExternalConnectionController.authorize') || !connectionAllowed(user, c, 'manage') || !providerAllowed(user, p, 'use')) {
                throw new UnauthorizedException('Invalid OAuth transaction');
            }
            const activity = m.create(ExternalConnectionActivity,{executionId:randomUUID(),connectionId:c.id,connectionSlug:c.slug,providerId:p.id,providerSlug:p.slug,
                actorUserId:user.sub,source:'api',eventType:'authorize',status:'started',startedAt:new Date()});
            const finish = async (status:string) => {
                activity.status=status;activity.completedAt=new Date();activity.durationMs=activity.completedAt.getTime()-activity.startedAt.getTime();
                await m.save(activity);
            };
            // Retire state even when consent is denied or the remote exchange fails.
            await m.delete(ExternalConnectionState, { connectionId: c.id });
            if (error || typeof code !== 'string' || !code || code.length > 8192) {
                c.status = 'error'; c.lastError = 'Authorisation declined or incomplete';
                await m.save(c);
                await finish('failed');
                return { connectionId: c.id, status: c.status };
            }
            let tokens: ExternalOAuthTokens, profile: { id: string; name: string };
            try {
                const enc = this.encryption();
                tokens = await this.adapters.get(p).exchange(p, enc.decrypt(p.clientSecret), code, enc.decrypt(tx.verifier), tx.redirectUri);
                if (this.adapters.get(p).capabilities.refresh === 'required' && !tokens.refreshToken) throw new ExternalOAuthError('invalid_response');
                profile = await this.adapters.get(p).profile(p, tokens.accessToken);
            } catch {
                c.status = 'error'; c.lastError = 'External authorisation failed; reconnect to retry';
                await m.save(c);
                await finish('failed');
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
            if (!p.isActive) throw new ConflictException('PROVIDER_DISABLED');
            if (!providerAllowed(user, p, 'use')) throw new ForbiddenException('PERMISSION_DENIED');
            const adapter = executionAdapter(p.code), resolved = adapter.resolve(request);
            if (!connectionAllowed(user, c, 'consume:' + resolved.operation.access as 'consume:read' | 'consume:write')) throw new NotFoundException('Connection not found');
            if (!adapter.allowsScopes(resolved.operation, c.grantedScopes)) throw new ForbiddenException('INSUFFICIENT_SCOPE');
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
            const refreshed = force || !!(cred.refreshToken && cred.expiresAt && cred.expiresAt.getTime() <= Date.now() + EXPIRY_MARGIN);
            if (!await this.refreshIfNeeded(m, c, p, cred, force)) return null;
            check(c, p, user);
            return { token: this.encryption().decrypt(cred.accessToken), refreshed, credentialId: cred.id, encrypted: cred.accessToken };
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
        const response = await sendExternalRequest(resolved, prepared.token);
        // Never expose transport config, request objects or credential-bearing response headers.
        const data = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
        if (data?.includes(prepared.token)) throw new ConflictException('PROVIDER_ERROR');
        return { status: response.status, data, refreshed: prepared.refreshed,
            retryAfter: response.headers?.['retry-after'], contentType: response.headers?.['content-type'] };
    }

    async refresh(connectionId: number, user: ActiveUserData) {
        return this.traceLifecycle(connectionId,user,'refresh',()=>this.refreshInternal(connectionId,user));
    }
    private async refreshInternal(connectionId: number, user: ActiveUserData) {
        return this.db.transaction(async m => {
            const c = await this.connection(m, connectionId, user, true);
            const p = await this.provider(m, c.providerId);
            const cred = await this.credential(m, c.id);
            if (!cred || c.status === 'revoked') throw new ConflictException('No active grant');
            if (!cred.refreshToken) throw new ConflictException('This grant does not support automatic refresh; reconnect instead');
            const ok = await this.refreshIfNeeded(m, c, p, cred, true);
            return { ok, ...connectionView(c) };
        });
    }
    private async refreshIfNeeded(m: EntityManager, c: ExternalConnection, p: ExternalConnectionProvider, cred: ExternalConnectionCredential, force: boolean) {
        if (!force && (!cred.expiresAt || cred.expiresAt.getTime() > Date.now() + (cred.refreshToken ? EXPIRY_MARGIN : 0))) return true;
        if (!cred.refreshToken) {
            c.status = 'expired'; c.lastError = 'Access token expired; reconnect to authorise again';
            await m.save(c);
            return false;
        }
        let tokens: ExternalOAuthTokens;
        try {
            const enc = this.encryption();
            tokens = await this.adapters.get(p).refresh(p, enc.decrypt(p.clientSecret), enc.decrypt(cred.refreshToken));
        } catch (e) {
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
        return this.traceLifecycle(connectionId,user,'test',()=>this.testInternal(connectionId,user));
    }
    private async testInternal(connectionId: number, user: ActiveUserData) {
        return this.db.transaction(async m => {
            const c = await this.connection(m, connectionId, user, true);
            const p = await this.provider(m, c.providerId);
            const cred = await this.credential(m, c.id);
            if (!cred || c.status === 'revoked') throw new ConflictException('No active grant');
            if (!await this.refreshIfNeeded(m, c, p, cred, false)) return { ok: false, ...connectionView(c) };
            try {
                const profile = await this.adapters.get(p).profile(p, this.encryption().decrypt(cred.accessToken));
                if (profile.id !== c.externalAccountId) throw new ExternalOAuthError('invalid_response');
                c.status = 'connected'; c.lastError = null;
                await m.save(c);
                const resources = await this.adapters.get(p).resources(p, this.encryption().decrypt(cred.accessToken));
                return { ok: true, ...connectionView(c), resources };
            } catch {
                c.status = 'error'; c.lastError = 'External connection test failed';
                await m.save(c);
                return { ok: false, ...connectionView(c) };
            }
        });
    }

    async revoke(connectionId: number, user: ActiveUserData) {
        return this.traceLifecycle(connectionId,user,'revoke',()=>this.revokeInternal(connectionId,user));
    }
    private async revokeInternal(connectionId: number, user: ActiveUserData) {
        return this.db.transaction(async m => {
            const c = await this.connection(m, connectionId, user, true);
            const p = await this.provider(m, c.providerId, false);
            const cred = await this.credential(m, c.id);
            if (cred && p.revocationUrl) {
                try {
                    const token = this.encryption().decrypt(cred.refreshToken || cred.accessToken);
                    await this.adapters.get(p).revoke(p, token, this.encryption().decrypt(p.clientSecret));
                }
                catch {
                    c.lastError = 'Remote revocation failed; retry';
                    await m.save(c);
                    return { ok: false, ...connectionView(c) };
                }
            }
            await m.delete(ExternalConnectionCredential, { connectionId: c.id });
            await m.delete(ExternalConnectionState, { connectionId: c.id });
            c.status = 'revoked'; c.lastError = null; c.grantedScopes = null;
            c.externalAccountId = null; c.externalAccountName = null;
            await m.save(c);
            return { ok: true, remoteRevoked: Boolean(cred && p.revocationUrl), ...connectionView(c) };
        });
    }
}
