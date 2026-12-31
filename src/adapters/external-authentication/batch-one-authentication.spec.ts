import axios from 'axios';
import { OAuth2AuthenticationAdapter } from './oauth2-authentication.adapter';
import { builtInPolicies, BuiltInProvider, validateProviderPolicy } from './provider-policy';
import { ExternalConnectionProvider } from '../../entities/external-connection-provider.entity';

import { ExternalAuthenticationAdapterFactory } from '../../factories/external-authentication-adapter.factory';
const factory = new ExternalAuthenticationAdapterFactory(new OAuth2AuthenticationAdapter());
const callback = 'https://solidx.example/oauth/callback';
const make = (code: BuiltInProvider): ExternalConnectionProvider => {
    const p = builtInPolicies[code];
    return Object.assign(new ExternalConnectionProvider(), { code, authenticationType: 'oauth2_authorization_code', clientId: 'client', authorizationUrl: p.auth,
        tokenUrl: p.token, profileUrl: p.profile, baseUrl: p.base, revocationUrl: null, scopes: p.scopes.join(' ') || 'read:user offline_access' });
};
const token = { access_token: 'access', refresh_token: 'refresh', token_type: 'bearer', expires_in: 3600 };
afterEach(() => jest.restoreAllMocks());

describe('Batch 1 provider strategies', () => {
    it.each(Object.keys(builtInPolicies) as BuiltInProvider[])('generates a bound authorization URL for %s', code => {
        const p = make(code);
        const u = new URL(factory.get(p).authorizationUrl(p, callback, 'state', 'challenge'));
        expect(u.searchParams.get('state')).toBe('state');
        expect(u.searchParams.get('redirect_uri')).toBe(callback);
        expect(u.searchParams.has('code_challenge')).toBe(builtInPolicies[code].pkce);
        if (code === 'slack') {
            expect(u.searchParams.get('user_scope')).toBe('users:read');
            expect(u.searchParams.has('scope')).toBe(false);
        }
        if (code === 'atlassian') expect(u.searchParams.get('audience')).toBe('api.atlassian.com');
        if (code === 'trello') expect([u.searchParams.get('prompt'), u.searchParams.has('audience')]).toEqual(['consent', false]);
    });
    it('resolves each provider to its own concrete adapter and falls back to generic OIDC', () => {
        const instances = Object.keys(builtInPolicies).map(code => factory.get(make(code as BuiltInProvider)));
        expect(new Set(instances.map(a => a.constructor)).size).toBe(9);
        expect(factory.get(Object.assign(make('linkedin'), { code: 'custom', scopes: 'openid' })).constructor).toBe(OAuth2AuthenticationAdapter);
    });
    it('keeps Microsoft tenant and token URLs matched and requires offline access', () => {
        const p = make('microsoft');
        p.authorizationUrl = p.authorizationUrl.replace('/common/', '/organizations/');
        expect(() => validateProviderPolicy(p)).toThrow();
        p.tokenUrl = p.tokenUrl.replace('/common/', '/organizations/');
        expect(() => validateProviderPolicy(p)).not.toThrow();
        expect(() => validateProviderPolicy({ ...p, scopes: 'openid' })).toThrow();
        expect(() => validateProviderPolicy({ ...p, profileUrl: 'https://api.github.com/user' })).toThrow();
    });
    it('uses X Basic auth and PKCE without putting the client secret in the body', async () => {
        const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: token });
        await factory.get(make('x')).exchange(make('x'), 'secret', 'code', 'verifier', callback);
        const [, body, config] = post.mock.calls[0];
        expect(Object.fromEntries(new URLSearchParams(body as string))).toMatchObject({ code_verifier: 'verifier', client_id: 'client' });
        expect(String(body)).not.toContain('client_secret');
        expect(config.headers.Authorization).toBe('Basic ' + Buffer.from('client:secret').toString('base64'));
    });
    it('exchanges Meta authorization for a longer-lived access-only token', async () => {
        const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: { access_token: 'short' } })
            .mockResolvedValueOnce({ data: { access_token: 'long', token_type: 'bearer', expires_in: 5184000 } });
        await expect(factory.get(make('facebook')).exchange(make('facebook'), 'secret', 'code', 'verifier', callback)).resolves.toMatchObject({ accessToken: 'long', expiresIn: 5184000, refreshToken: undefined });
        expect(get.mock.calls[1][1].params).toMatchObject({ grant_type: 'fb_exchange_token', fb_exchange_token: 'short' });
        expect(get.mock.calls[1][1]).toMatchObject({ maxRedirects: 0, proxy: false });
    });
    it('accepts optional refresh and no-expiry grants only for documented providers', async () => {
        const post = jest.spyOn(axios, 'post').mockResolvedValueOnce({ data: { access_token: 'linkedin', expires_in: 3600 } })
            .mockResolvedValueOnce({ data: { access_token: 'github', token_type: 'bearer', scope: 'read:user,user:email' } })
            .mockResolvedValueOnce({ data: { error: 'bad_refresh_token' } });
        await expect(factory.get(make('linkedin')).exchange(make('linkedin'), 'secret', 'code', 'verifier', callback)).resolves.toMatchObject({ refreshToken: undefined });
        await expect(factory.get(make('github')).exchange(make('github'), 'secret', 'code', 'verifier', callback)).resolves.toMatchObject({ expiresIn: null, scopes: 'read:user user:email' });
        expect(post.mock.calls[1][2].headers.Accept).toBe('application/json');
        await expect(factory.get(make('github')).refresh(make('github'), 'secret', 'refresh')).rejects.toThrow('invalid_grant');
    });
    it('stores only Slack user tokens and rotates user refresh tokens', async () => {
        const user = { ...token, token_type: 'user', access_token: 'user-access' };
        const post = jest.spyOn(axios, 'post').mockResolvedValueOnce({ data: { ok: true, access_token: 'bot', authed_user: user } })
            .mockResolvedValueOnce({ data: { ok: true, ...user, refresh_token: 'rotated' } })
            .mockResolvedValueOnce({ data: { ok: true, access_token: 'bot', token_type: 'bot' } });
        await expect(factory.get(make('slack')).exchange(make('slack'), 'secret', 'code', 'verifier', callback)).resolves.toMatchObject({ accessToken: 'user-access' });
        await expect(factory.get(make('slack')).refresh(make('slack'), 'secret', 'refresh')).resolves.toMatchObject({ refreshToken: 'rotated' });
        await expect(factory.get(make('slack')).exchange(make('slack'), 'secret', 'code', 'verifier', callback)).rejects.toThrow('invalid_response');
        expect(post.mock.calls[0][1]).not.toContain('code_verifier');
    });
    it('asks Linear for comma-separated scopes and identifies the user and workspace', async () => {
        const p = Object.assign(make('linear'), { scopes: 'read write' });
        const u = new URL(factory.get(p).authorizationUrl(p, callback, 'state', 'challenge'));
        expect([u.searchParams.get('scope'), u.searchParams.get('prompt')]).toEqual(['read,write', 'consent']);
        const post = jest.spyOn(axios, 'post').mockResolvedValueOnce({ data: { ...token, scope: ['read', 'write'] } })
            .mockResolvedValueOnce({ data: { data: { viewer: { id: 'u', name: 'Member', organization: { name: 'Acme' } } } } }).mockResolvedValueOnce({ data: {} });
        await expect(factory.get(p).exchange(p, 'secret', 'code', 'verifier', callback)).resolves.toMatchObject({ scopes: 'read write', refreshToken: 'refresh' });
        await expect(factory.get(p).profile(p, 'access')).resolves.toEqual({ id: 'u', name: 'Member @ Acme' });
        expect(post.mock.calls[1][2].headers.Authorization).toBe('Bearer access');
        await factory.get(p).revoke(Object.assign(p, { revocationUrl: 'https://api.linear.app/oauth/revoke' }), 'refresh');
        expect(post.mock.calls[2].slice(0, 2)).toEqual(['https://api.linear.app/oauth/revoke', 'token=refresh']);
    });
    it('exchanges Atlassian JSON and discovers accessible sites', async () => {
        const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: token });
        await factory.get(make('atlassian')).exchange(make('atlassian'), 'secret', 'code', 'verifier', callback);
        expect(post.mock.calls[0][1]).toMatchObject({ client_secret: 'secret', grant_type: 'authorization_code' });
        expect(post.mock.calls[0][2].headers['Content-Type']).toBe('application/json');
        const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: [{ id: 'cloud', name: 'Jira', url: 'https://example.atlassian.net', unexpected: 'discard' }] });
        await expect(factory.get(make('atlassian')).resources(make('atlassian'), 'access')).resolves.toEqual([{ id: 'cloud', name: 'Jira', url: 'https://example.atlassian.net' }]);
        expect(get.mock.calls[0][0]).toBe('https://api.atlassian.com/oauth/token/accessible-resources');
    });
    it.each([
        ['microsoft', { sub: 'm', name: 'Member' }, 'm'],
        ['linkedin', { sub: 'l', name: 'Member' }, 'l'],
        ['facebook', { id: 'f', name: 'Member' }, 'f'],
        ['x', { data: { id: 'x', username: 'Member' } }, 'x'],
        ['github', { id: 123, login: 'Member' }, '123'],
        ['atlassian', { account_id: 'a', name: 'Member' }, 'a'],
        ['trello', { id: 't', fullName: 'Member', username: 'member1' }, 't'],
    ] as [BuiltInProvider, any, string][])('normalizes %s identity', async (code, data, id) => {
        jest.spyOn(axios, 'get').mockResolvedValue({ data });
        await expect(factory.get(make(code)).profile(make(code), 'access')).resolves.toEqual({ id, name: 'Member' });
    });
    it('normalizes Slack workspace and user identity, rejects bot identity', async () => {
        jest.spyOn(axios, 'post').mockResolvedValueOnce({ data: { ok: true, team_id: 'T', user_id: 'U', user: 'Member', team: 'Workspace' } })
            .mockResolvedValueOnce({ data: { ok: true, team_id: 'T', user_id: 'U', bot_id: 'B' } });
        await expect(factory.get(make('slack')).profile(make('slack'), 'access')).resolves.toEqual({ id: 'T:U', name: 'Member @ Workspace' });
        await expect(factory.get(make('slack')).profile(make('slack'), 'access')).rejects.toThrow('provider_error');
    });
});
