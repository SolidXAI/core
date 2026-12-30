import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { ExternalApiPolicy, ExternalExecutionRequest, ExternalOperation, IExternalExecutionAdapter } from './contracts';
import { API_KEY } from '../external-authentication/authentication-types';
import { credentialFields } from '../external-authentication/credential-fields';
import { providerPolicy } from '../external-authentication/provider-policy';
import type { ExternalConnection } from '../../entities/external-connection.entity';
import { providerExecutions } from './providers';

function plain(value: unknown): value is Record<string, any> {
    return !!value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
export function validateExecutionInput(r: ExternalExecutionRequest) {
    if (!plain(r) || Object.keys(r).some(k => !['connectionId','operation','params','query','headers','body','timeoutMs','correlationId'].includes(k)) ||
        !Number.isSafeInteger(r.connectionId) || r.connectionId <= 0 || typeof r.operation !== 'string' || !/^[a-z][A-Za-z0-9.-]{0,127}$/.test(r.operation) ||
        (r.timeoutMs !== undefined && (!Number.isSafeInteger(r.timeoutMs) || r.timeoutMs < 1 || r.timeoutMs > 60000)) ||
        (r.correlationId !== undefined && (typeof r.correlationId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(r.correlationId)))) throw new BadRequestException('Invalid external execution request');
    if (r.params !== undefined && !plain(r.params)) throw new BadRequestException('Invalid operation parameters');
    if (r.query !== undefined && !plain(r.query) || r.headers !== undefined && !plain(r.headers)) throw new BadRequestException('Invalid query or headers');
    if (r.body !== undefined && !plain(r.body)) throw new BadRequestException('Invalid JSON request body');
}
/** Fills the `:name` segments of a path. Each value stays one segment: nothing that could reach another path is accepted. */
function buildPath(template: string, params: Record<string, unknown>) {
    const names = template.split('/').filter(s => s.startsWith(':')).map(s => s.slice(1));
    if (Object.keys(params).length !== names.length || names.some(name => !Object.prototype.hasOwnProperty.call(params, name))) throw new BadRequestException('Invalid operation parameters');
    return template.split('/').map(segment => {
        if (!segment.startsWith(':')) return segment;
        const value = params[segment.slice(1)], text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
        // Encoding does not make dot segments safe, so refuse them. Slashes and percent signs are refused because some servers decode twice.
        if (typeof text !== 'string' || text.length > 1024 || !/^[A-Za-z0-9._~=+@:-]+$/.test(text) || /^\.+$/.test(text)) throw new BadRequestException('Invalid operation parameters');
        return encodeURIComponent(text);
    }).join('/');
}
/** A stored site is checked again on every request, because the credential is about to be sent there. */
function apiOrigin(code: string, { origin }: ExternalApiPolicy, stored: ExternalConnection['credentialFields']) {
    if (typeof origin === 'string') return origin;
    try { return 'https://' + credentialFields(providerPolicy(code).apiKey, stored)[origin.siteField]; }
    catch { throw new ConflictException('CONNECTION_NOT_READY'); }
}
/** Rules shared by all providers. Only operations listed under ./providers are allowed; anything unknown fails closed. */
export function executionAdapter(code: string): IExternalExecutionAdapter {
    const provider = Object.prototype.hasOwnProperty.call(providerExecutions, code) ? providerExecutions[code] : undefined;
    const find: IExternalExecutionAdapter['find'] = name => Object.entries(provider?.apis ?? {})
        .flatMap(([api, policy]) => policy.operations.filter(o => o.name === name).map(operation => ({ api, policy, operation })))[0];
    return {
        find,
        resolve(r, connection) {
            validateExecutionInput(r);
            if (!provider) throw new ForbiddenException('DESTINATION_NOT_ALLOWED');
            const found = find(r.operation);
            if (!found) throw new ForbiddenException('OPERATION_NOT_ALLOWED');
            const { api, policy, operation } = found;
            if (policy.authentication && policy.authentication !== connection?.authenticationType) throw new ForbiddenException('OPERATION_NOT_ALLOWED');
            if (r.body !== undefined && ['GET','HEAD','DELETE'].includes(operation.method)) throw new BadRequestException('Invalid JSON request body');
            const url = new URL(apiOrigin(code, policy, connection?.credentialFields) + buildPath(operation.template, r.params ?? {}));
            for (const [key, values] of Object.entries(r.query ?? {})) {
                if (!operation.query?.includes(key)) throw new ForbiddenException('OPERATION_NOT_ALLOWED');
                for (const value of Array.isArray(values) ? values : [values]) {
                    if (!['string','number','boolean'].includes(typeof value) || typeof value === 'number' && !Number.isFinite(value)) throw new BadRequestException('Invalid query value');
                    url.searchParams.append(key, String(value));
                }
            }
            if (url.href.length > 8192) throw new BadRequestException('External URL too long');
            const headers: Record<string,string> = { Accept:'application/json' };
            for (const [key,value] of Object.entries(r.headers ?? {})) {
                if (key.toLowerCase() !== 'accept' || value !== 'application/json') throw new ForbiddenException('OPERATION_NOT_ALLOWED');
            }
            const content = operation.toBody ? operation.toBody(r.body) : r.body;
            let body: string | undefined;
            if (content !== undefined) {
                try { body = JSON.stringify(content); } catch { throw new BadRequestException('Invalid JSON body'); }
                if (Buffer.byteLength(body) > 2*1024*1024) throw new BadRequestException('External request too large');
                headers['Content-Type'] = 'application/json';
            }
            operation.validateBody?.(r.body);
            Object.assign(headers, provider.headers);
            return {url,api,operation,body,headers,timeoutMs:r.timeoutMs ?? 15000};
        },
        allowsScopes(operation, granted) {
            const scopes = new Set((granted ?? '').split(/[\s,]+/).filter(Boolean));
            return !operation.scopes.length || operation.scopes.some(s => scopes.has(s));
        },
        forbiddenCode(body) { return provider?.forbiddenCode?.(body) ?? 'PROVIDER_ACCESS_DENIED'; },
        statusOf(answer) { return provider?.statusOf?.(answer) ?? answer.status; },
        isApplicationError(data) { return provider?.isApplicationError?.(data) ?? false; },
    };
}
/** OAuth grants list their scopes. SolidX cannot see what an API key may do, so the provider refuses what it does not allow. */
export function connectionScopesAllow(adapter: IExternalExecutionAdapter, operation: ExternalOperation, c: Pick<ExternalConnection, 'authenticationType' | 'grantedScopes'>) {
    return c.authenticationType === API_KEY || adapter.allowsScopes(operation, c.grantedScopes);
}
