import { providerDefinitions } from '../../external-authentication/provider-policy';
import { executionAdapter } from '../policy';
import { apiKeyAdapters } from '../../external-authentication/providers';
import { providerExecutions } from './index';

const apis = Object.entries(providerExecutions).flatMap(([code, provider]) => Object.entries(provider.apis).map(([api, policy]) => ({ code, api, policy })));
const operations = apis.flatMap(({ code, api, policy }) => policy.operations.map(operation => ({ code, api, policy, operation, label: code + ' ' + operation.name })));

const SITE = 'acme.atlassian.net';
const connection = (policy: any): any => ({ authenticationType: policy.authentication ?? 'oauth2_authorization_code', credentialFields: { site: SITE, email: 'a@example.com' } });
const bodies: Record<string, any> = { 'gmail.messages.send': { raw: 'abc' }, 'gmail.drafts.create': { message: { raw: 'abc' } }, 'gmail.drafts.update': { message: { raw: 'abc', threadId: 't1' } }, 'gmail.drafts.send': { id: 'd1' }, 'trello.cards.create': { idList: 'L1', name: 'Card' }, 'trello.cards.update': { idList: 'L2' }, 'trello.cards.comment': { text: 'Hi' },
    'linear.issues.search': { term: 'a' }, 'linear.issues.get': { id: 'ENG-1' }, 'linear.issues.create': { teamId: 'T1', title: 'A' }, 'linear.issues.update': { id: 'ENG-1', stateId: 'S1' }, 'linear.comments.create': { issueId: 'ENG-1', body: 'Hi' } };
const originOf = (policy: any) => typeof policy.origin === 'string' ? policy.origin : 'https://' + SITE;
describe('provider operation catalogue', () => {
    it('covers exactly the providers people can sign in to', () => {
        expect(Object.keys(providerExecutions).sort()).toEqual(Object.keys(providerDefinitions).sort());
    });
    it('gives every operation its own name', () => {
        const names = operations.map(o => o.operation.name);
        expect(new Set(names).size).toBe(names.length);
    });
    it.each(apis)('$code $api has a plain https origin, or a site its key definition checks', ({ code, policy }) => {
        if (typeof policy.origin !== 'string') {
            const { siteField } = policy.origin;
            expect(policy.authentication).toBe('api_key');
            expect(apiKeyAdapters[code].definition.fields.find(f => f.name === siteField)).toMatchObject({ type: 'site', fixed: true, hostSuffix: expect.stringMatching(/^\.[a-z]+\.[a-z]+$/) });
            return;
        }
        expect(new URL(policy.origin).origin).toBe(policy.origin);
        expect(policy.origin.startsWith('https://')).toBe(true);
    });
    it.each(operations)('$label resolves to its own address', ({ code, api, policy, operation }) => {
        const params = Object.fromEntries((operation.template.match(/:[a-z]+/gi) ?? []).map(name => [name.slice(1), 'abc_1-2']));
        const body = bodies[operation.name];
        const resolved = executionAdapter(code).resolve({ connectionId: 1, operation: operation.name, params, body }, connection(policy));
        expect(resolved).toMatchObject({ api, operation });
        expect(resolved.url.href).toBe(originOf(policy) + operation.template.replace(/:[a-z]+/gi, 'abc_1-2'));
    });
    // Reviewed by hand: changing this list changes what people who already hold consume:read or consume:write can do.
    it('labels these operations as writes, and all others as reads', () => {
        expect(operations.filter(o => o.operation.access === 'write').map(o => o.operation.name).sort()).toEqual([
            'gmail.drafts.create', 'gmail.drafts.delete', 'gmail.drafts.send', 'gmail.drafts.update',
            'gmail.labels.create', 'gmail.labels.delete', 'gmail.labels.update',
            'gmail.messages.modify', 'gmail.messages.send',
            'linear.comments.create', 'linear.issues.create', 'linear.issues.update',
            'trello.cards.comment', 'trello.cards.create', 'trello.cards.update',
        ]);
    });
    it('keeps Jira to API tokens with a valid stored site, and the identity API to OAuth', () => {
        const jira = { connectionId: 1, operation: 'jira.issues.get', params: { issueIdOrKey: 'PROJ-12' } }, me = { connectionId: 1, operation: 'atlassian.me' };
        const at = (request: any, authenticationType?: any, site?: any) => () => executionAdapter('atlassian').resolve(request, authenticationType && { authenticationType, credentialFields: site && { site, email: 'a@example.com' } });
        expect(at(jira, 'api_key', SITE)().url.href).toBe('https://acme.atlassian.net/rest/api/3/issue/PROJ-12');
        for (const refused of [at(jira), at(jira, 'oauth2_authorization_code', SITE), at(me), at(me, 'api_key', SITE)]) expect(refused).toThrow('OPERATION_NOT_ALLOWED');
        for (const site of [undefined, 'evil.example', 'acme.atlassian.net.evil.example', '169.254.169.254']) expect(at(jira, 'api_key', site)).toThrow('CONNECTION_NOT_READY');
    });
    it('lists Jira projects without needing one', () => {
        const c: any = { authenticationType: 'api_key', credentialFields: { site: SITE, email: 'a@example.com' } };
        const at = (query?: any) => executionAdapter('atlassian').resolve({ connectionId: 1, operation: 'jira.projects.list', query }, c);
        expect(at().url.href).toBe('https://acme.atlassian.net/rest/api/3/project/search');
        expect(at({ startAt: 50, maxResults: 50, keys: ['A', 'B'] }).url.search).toBe('?startAt=50&maxResults=50&keys=A&keys=B');
        expect(at().operation.access).toBe('read');
        expect(() => at({ action: 'edit' })).toThrow('OPERATION_NOT_ALLOWED');
    });
    it('corrects misleading answers: Jira hides a rejected token, Trello reports a missing permission as 401', () => {
        const failed = { 'x-seraph-loginreason': 'AUTHENTICATED_FAILED' };
        const status = (code: string, status: number, headers = {}, body = '') => executionAdapter(code).statusOf({ status, headers, body });
        expect(status('atlassian', 200, failed)).toBe(401);
        for (const headers of [{}, { 'x-seraph-loginreason': 'OK' }]) expect(status('atlassian', 200, headers)).toBe(200);
        for (const code of ['github', 'other']) expect(status(code, 200, failed)).toBe(200);
        expect(status('trello', 401, {}, 'unauthorized permission requested')).toBe(403);
        for (const body of ['invalid token', 'invalid key', 'expired token', '']) expect(status('trello', 401, {}, body)).toBe(401);
        expect(status('github', 401, {}, 'unauthorized')).toBe(401);
    });
    it('runs Trello operations with either method and only accepts known card fields', () => {
        const at = (operation: string, body?: any, params?: any) => () => executionAdapter('trello').resolve({ connectionId: 1, operation, body, params });
        const create = (extra: any) => at('trello.cards.create', { idList: 'L1', name: 'A', ...extra });
        expect(create({ due: '2027-01-01T00:00:00Z', idLabels: ['a1'], pos: 'top' })().url.href).toBe('https://api.trello.com/1/cards');
        expect(at('trello.cards.update', { due: null, closed: true }, { id: 'C1' })().operation.method).toBe('PUT');
        for (const extra of [{ key: 'k' }, { token: 't' }, { urlSource: 'https://x.example' }, { idCardSource: 'C' }, { idList: '../x' }, { pos: -1 }, { due: 'soon' }, { idMembers: 'a' }, { constructor: 'x' }]) expect(create(extra)).toThrow('Invalid Trello request body');
        for (const refused of [at('trello.cards.create'), at('trello.cards.create', { name: 'A' }), at('trello.cards.update', {}, { id: 'C1' }), at('trello.cards.comment', { text: ' ' }, { id: 'C1' })]) expect(refused).toThrow('Invalid Trello request body');
        expect(() => executionAdapter('trello').resolve({ connectionId: 1, operation: 'trello.boards.list', query: { token: 't' } })).toThrow('OPERATION_NOT_ALLOWED');
    });
    it('sends Linear only its own queries, with checked values', () => {
        const at = (operation: string, body?: any) => () => executionAdapter('linear').resolve({ connectionId: 1, operation, body });
        const sent = (operation: string, body?: any) => JSON.parse(at(operation, body)().body);
        expect(sent('linear.me')).toEqual({ query: expect.stringContaining('viewer'), variables: {} });
        expect(sent('linear.issues.list', { first: 5, filter: { team: { key: { eq: 'ENG' } } } }).variables).toEqual({ first: 5, filter: { team: { key: { eq: 'ENG' } } } });
        expect(sent('linear.issues.create', { teamId: 'T1', title: 'A' })).toEqual({ query: expect.stringMatching(/^mutation/), variables: { input: { teamId: 'T1', title: 'A' } } });
        expect(sent('linear.issues.update', { id: 'ENG-1', assigneeId: null }).variables).toEqual({ id: 'ENG-1', input: { assigneeId: null } });
        for (const refused of [at('linear.me', { query: '{ users { nodes { id } } }' }), at('linear.issues.list', { first: 101 }), at('linear.issues.list', { filter: 'x' }), at('linear.issues.get'), at('linear.issues.get', { id: 'a b' }),
            at('linear.issues.create', { teamId: 'T1' }), at('linear.issues.create', { teamId: 'T1', title: ' ' }), at('linear.issues.create', { teamId: 'T1', title: 'A', createAsUser: 'x' }), at('linear.issues.update', { id: 'ENG-1', trashed: true }),
            at('linear.issues.update', { id: 'ENG-1', priority: 9 }), at('linear.issues.update', { id: 'ENG-1', dueDate: 'soon' }), at('linear.me', JSON.parse('{"constructor":1}'))]) expect(refused).toThrow('Invalid Linear request body');
    });
    it('reads failures from the Linear response, not from its status', () => {
        const a = executionAdapter('linear'), status = (code: string, message = '', http = 200) => a.statusOf({ status: http, headers: {}, body: JSON.stringify({ errors: [{ message, extensions: { code } }] }) });
        expect([status('AUTHENTICATION_ERROR'), status('FORBIDDEN'), status('RATELIMITED', '', 400), status('INPUT_ERROR', '', 400), status('OTHER')]).toEqual([401, 403, 429, 400, 200]);
        expect(status('AUTHENTICATION_ERROR', 'Invalid scope: `write` required', 401)).toBe(403);
        for (const body of [undefined, '', '{"errors" broken', '{"data":{"title":"\\"errors\\""}}']) expect(a.statusOf({ status: 200, headers: {}, body })).toBe(200);
        expect([a.isApplicationError({ data: null, errors: [{}] }), a.isApplicationError({ data: {} }), a.isApplicationError(null)]).toEqual([true, false, false]);
    });
    it('sends the User-Agent only to GitHub', () => {
        expect(executionAdapter('github').resolve({ connectionId: 1, operation: 'github.user' }).headers).toEqual({ Accept: 'application/json', 'User-Agent': 'SolidX' });
        expect(executionAdapter('google').resolve({ connectionId: 1, operation: 'gmail.labels.list' }).headers).toEqual({ Accept: 'application/json' });
    });
    it('treats ok: false as a failure only for Slack', () => {
        expect(executionAdapter('slack').isApplicationError({ ok: false })).toBe(true);
        expect(executionAdapter('slack').isApplicationError({ ok: true })).toBe(false);
        expect(executionAdapter('google').isApplicationError({ ok: false })).toBe(false);
    });
    it.each([undefined, { raw: 1 }, { raw: 'abc', userId: 'other' }])('rejects the Gmail send body %j', body => {
        expect(() => executionAdapter('google').resolve({ connectionId: 1, operation: 'gmail.messages.send', body })).toThrow('Invalid Gmail send body');
    });
    it.each(['other', 'constructor', '__proto__'])('refuses everything for the unlisted code %s', code => {
        const adapter = executionAdapter(code);
        expect(() => adapter.resolve({ connectionId: 1, operation: 'gmail.messages.list' })).toThrow('DESTINATION_NOT_ALLOWED');
        expect(adapter.forbiddenCode('{}')).toBe('PROVIDER_ACCESS_DENIED');
    });
    it.each([
        ['gmail.drafts.create', undefined], ['gmail.drafts.create', {}], ['gmail.drafts.create', { raw: 'abc' }], ['gmail.drafts.create', { message: { raw: 'abc', labelIds: ['SENT'] } }],
        ['gmail.drafts.create', { message: ['abc'] }], ['gmail.drafts.create', { id: 'x', message: { raw: 'abc' } }], ['gmail.drafts.update', { message: { threadId: 't1' } }],
        ['gmail.drafts.send', { message: { raw: 'abc' } }], ['gmail.drafts.send', { id: 'd1', message: { raw: 'abc' } }], ['gmail.drafts.send', { id: '' }],
    ])('refuses %s with body %j', (operation, body: any) => {
        const params = operation === 'gmail.drafts.update' ? { id: 'd1' } : undefined;
        expect(() => executionAdapter('google').resolve({ connectionId: 1, operation, params, body })).toThrow('Invalid Gmail');
    });
});
