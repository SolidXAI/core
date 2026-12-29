import { providerDefinitions } from '../../external-authentication/provider-policy';
import { executionAdapter } from '../policy';
import { providerExecutions } from './index';

const apis = Object.entries(providerExecutions).flatMap(([code, provider]) => Object.entries(provider.apis).map(([api, policy]) => ({ code, api, policy })));
const operations = apis.flatMap(({ code, api, policy }) => policy.operations.map(operation => ({ code, api, policy, operation, label: code + ' ' + operation.name })));

describe('provider operation catalogue', () => {
    it('covers exactly the providers people can sign in to', () => {
        expect(Object.keys(providerExecutions).sort()).toEqual(Object.keys(providerDefinitions).sort());
    });
    it('gives every operation its own name', () => {
        const names = operations.map(o => o.operation.name);
        expect(new Set(names).size).toBe(names.length);
    });
    it.each(apis)('$code $api has a plain https origin', ({ policy }) => {
        expect(new URL(policy.origin).origin).toBe(policy.origin);
        expect(policy.origin.startsWith('https://')).toBe(true);
    });
    it.each(operations)('$label resolves to its own address', ({ code, api, policy, operation }) => {
        const params = Object.fromEntries((operation.template.match(/:[a-z]+/gi) ?? []).map(name => [name.slice(1), 'abc_1-2']));
        const body = operation.validateBody ? { raw: 'abc' } : undefined;
        const resolved = executionAdapter(code).resolve({ connectionId: 1, operation: operation.name, params, body });
        expect(resolved).toMatchObject({ api, operation });
        expect(resolved.url.href).toBe(policy.origin + operation.template.replace(/:[a-z]+/gi, 'abc_1-2'));
    });
    // Reviewed by hand: changing this list changes what people who already hold consume:read or consume:write can do.
    it('labels these operations as writes, and all others as reads', () => {
        expect(operations.filter(o => o.operation.access === 'write').map(o => o.operation.name).sort()).toEqual([
            'gmail.drafts.create', 'gmail.drafts.delete', 'gmail.drafts.send', 'gmail.drafts.update',
            'gmail.labels.create', 'gmail.labels.delete', 'gmail.labels.update',
            'gmail.messages.modify', 'gmail.messages.send',
        ]);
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
});
