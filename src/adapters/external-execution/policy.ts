import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ExternalExecutionRequest, ExternalOperation, IExternalExecutionAdapter, ResolvedExternalRequest } from './contracts';

const gmail = 'https://www.googleapis.com/auth/gmail.';
const read = [gmail+'readonly', gmail+'modify', gmail+'metadata', 'https://mail.google.com/'];
const search = [gmail+'readonly', gmail+'modify', 'https://mail.google.com/'];
const draft = [gmail+'compose', gmail+'modify', 'https://mail.google.com/'];
const send = [gmail+'send', ...draft];
const modify = [gmail+'modify', 'https://mail.google.com/'];
const labels = [gmail+'labels', ...modify];
const op = (name: string, method: ExternalOperation['method'], template: string, access: ExternalOperation['access'], scopes: string[], query: string[] = []): ExternalOperation => ({name, method, template, access, scopes, query});
const gmailOps = [
    op('gmail.messages.list','GET','/gmail/v1/users/me/messages','read',search,['q','maxResults','pageToken','labelIds','includeSpamTrash']),
    op('gmail.messages.get','GET','/gmail/v1/users/me/messages/:id','read',read,['format','metadataHeaders']),
    op('gmail.messages.send','POST','/gmail/v1/users/me/messages/send','write',send),
    op('gmail.messages.modify','POST','/gmail/v1/users/me/messages/:id/modify','write',modify),
    op('gmail.drafts.list','GET','/gmail/v1/users/me/drafts','read',draft,['q','maxResults','pageToken','includeSpamTrash']),
    op('gmail.drafts.get','GET','/gmail/v1/users/me/drafts/:id','read',draft,['format']),
    op('gmail.drafts.create','POST','/gmail/v1/users/me/drafts','write',draft),
    op('gmail.drafts.update','PUT','/gmail/v1/users/me/drafts/:id','write',draft),
    op('gmail.drafts.delete','DELETE','/gmail/v1/users/me/drafts/:id','write',draft),
    op('gmail.drafts.send','POST','/gmail/v1/users/me/drafts/send','write',draft),
    op('gmail.labels.list','GET','/gmail/v1/users/me/labels','read',[...read,...labels]),
    op('gmail.labels.get','GET','/gmail/v1/users/me/labels/:id','read',[...read,...labels]),
    op('gmail.labels.create','POST','/gmail/v1/users/me/labels','write',labels),
    op('gmail.labels.update','PATCH','/gmail/v1/users/me/labels/:id','write',labels),
    op('gmail.labels.delete','DELETE','/gmail/v1/users/me/labels/:id','write',labels),
];
type ApiPolicy = { origin: string; operations: ExternalOperation[] };
/** Explicit reviewed operations only. Unknown provider, API, path, method or query fails closed. */
const policies: Record<string, Record<string, ApiPolicy>> = {
    google: {
        gmail: { origin:'https://gmail.googleapis.com', operations: gmailOps },
        drive: { origin:'https://www.googleapis.com', operations:[
            op('drive.files.list','GET','/drive/v3/files','read',['https://www.googleapis.com/auth/drive.readonly','https://www.googleapis.com/auth/drive','https://www.googleapis.com/auth/drive.metadata.readonly'],['q','fields','pageSize','pageToken']),
            op('drive.files.get','GET','/drive/v3/files/:id','read',['https://www.googleapis.com/auth/drive.readonly','https://www.googleapis.com/auth/drive','https://www.googleapis.com/auth/drive.metadata.readonly'],['fields']),
        ] }
    },
    microsoft: { graph: { origin:'https://graph.microsoft.com', operations:[op('graph.me','GET','/v1.0/me','read',['User.Read'],['$select'])] } },
    github: { github: { origin:'https://api.github.com', operations:[op('github.user','GET','/user','read',['read:user','user'])] } },
    slack: { slack: { origin:'https://slack.com', operations:[op('slack.auth.test','POST','/api/auth.test','read',[])] } },
    facebook: { graph: { origin:'https://graph.facebook.com', operations:[op('facebook.me','GET','/v24.0/me','read',['public_profile'],['fields'])] } },
    linkedin: { linkedin: { origin:'https://api.linkedin.com', operations:[op('linkedin.userinfo','GET','/v2/userinfo','read',['openid'])] } },
    x: { x: { origin:'https://api.x.com', operations:[op('x.me','GET','/2/users/me','read',['users.read'],['user.fields'])] } },
    atlassian: { atlassian: { origin:'https://api.atlassian.com', operations:[op('atlassian.me','GET','/me','read',['read:me'])] } },
};
function plain(value: unknown): value is Record<string, any> {
    return !!value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
export function validateExecutionInput(r: ExternalExecutionRequest) {
    if (!plain(r) || Object.keys(r).some(k => !['connectionId','api','method','path','query','headers','body','timeoutMs','correlationId'].includes(k)) ||
        !Number.isSafeInteger(r.connectionId) || r.connectionId <= 0 || typeof r.api !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(r.api) ||
        !['GET','POST','PUT','PATCH','DELETE','HEAD'].includes(r.method) || typeof r.path !== 'string' || r.path.length > 2048 ||
        !/^\/[A-Za-z0-9_~.-]+(?:\/[A-Za-z0-9_~.-]+)*$/.test(r.path) || r.path.split('/').some(s => s === '.' || s === '..') ||
        (r.timeoutMs !== undefined && (!Number.isSafeInteger(r.timeoutMs) || r.timeoutMs < 1 || r.timeoutMs > 60000)) ||
        (r.correlationId !== undefined && (typeof r.correlationId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(r.correlationId)))) throw new BadRequestException('Invalid external execution request');
    if (r.query !== undefined && !plain(r.query) || r.headers !== undefined && !plain(r.headers)) throw new BadRequestException('Invalid query or headers');
    if (r.body !== undefined && (['GET','HEAD','DELETE'].includes(r.method) || !plain(r.body))) throw new BadRequestException('Invalid JSON request body');
}
function matches(template: string, path: string) {
    const a = template.split('/'), b = path.split('/');
    return a.length === b.length && a.every((s,i) => s.startsWith(':') ? /^[A-Za-z0-9_-]+$/.test(b[i]) : s === b[i]);
}
export function executionAdapter(code: string): IExternalExecutionAdapter {
    return {
        resolve(r) {
            validateExecutionInput(r);
            const provider = Object.prototype.hasOwnProperty.call(policies, code) ? policies[code] : undefined;
            const api = provider && Object.prototype.hasOwnProperty.call(provider,r.api) ? provider[r.api] : undefined;
            if (!api) throw new ForbiddenException('DESTINATION_NOT_ALLOWED');
            const operation = api.operations.find(o => o.method === r.method && matches(o.template,r.path));
            if (!operation) throw new ForbiddenException('OPERATION_NOT_ALLOWED');
            const url = new URL(api.origin + r.path);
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
            let body: string | undefined;
            if (r.body !== undefined) {
                try { body = JSON.stringify(r.body); } catch { throw new BadRequestException('Invalid JSON body'); }
                if (Buffer.byteLength(body) > 2*1024*1024) throw new BadRequestException('External request too large');
                headers['Content-Type'] = 'application/json';
            }
            // Do not allow request arguments that can select an unrelated identity or arbitrary URL.
            if (operation.name === 'gmail.messages.send' && (Object.keys(r.body ?? {}).some(k => k !== 'raw' && k !== 'threadId') || typeof (r.body as any)?.raw !== 'string')) throw new BadRequestException('Invalid Gmail send body');
            if (code === 'github') headers['User-Agent'] = 'SolidX';
            return {url,operation,body,headers,timeoutMs:r.timeoutMs ?? 15000};
        },
        allowsScopes(operation, granted) {
            const scopes = new Set((granted ?? '').split(/[\s,]+/).filter(Boolean));
            return !operation.scopes.length || operation.scopes.some(s => scopes.has(s));
        },
        isApplicationError(data) { return code === 'slack' && plain(data) && data.ok !== true; },
    };
}
