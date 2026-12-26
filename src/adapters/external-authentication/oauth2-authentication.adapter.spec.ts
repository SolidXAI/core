import axios from 'axios';
import { OAuth2AuthenticationAdapter } from './oauth2-authentication.adapter';
import { ExternalConnectionProvider } from '../../entities/external-connection-provider.entity';

const provider = Object.assign(new ExternalConnectionProvider(), {
    clientId: 'client-id', authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token', revocationUrl: 'https://oauth2.googleapis.com/revoke',
    profileUrl: 'https://openidconnect.googleapis.com/v1/userinfo', scopes: 'openid email',
});
afterEach(() => jest.restoreAllMocks());
describe('OAuth2AuthenticationAdapter', () => {
    it('exchanges code via TLS form body and never follows redirects or forwards via a configured proxy', async () => {
        const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { access_token: 'access', refresh_token: 'refresh', expires_in: 3600, token_type: 'Bearer' } });
        await expect(new OAuth2AuthenticationAdapter().exchange(provider, 'secret', 'code', 'verifier', 'http://localhost/callback')).resolves.toEqual({
            accessToken: 'access', refreshToken: 'refresh', expiresIn: 3600, scopes: undefined,
        });
        const [url, form, options] = post.mock.calls[0];
        expect(url).toBe(provider.tokenUrl);
        expect(Object.fromEntries(new URLSearchParams(form as string))).toMatchObject({ client_secret: 'secret', code: 'code', code_verifier: 'verifier', grant_type: 'authorization_code' });
        expect(options).toMatchObject({ maxRedirects: 0, proxy: false, timeout: 10000 });
    });
    it('rejects non-Bearer and malformed token responses', async () => {
        jest.spyOn(axios, 'post').mockResolvedValue({ data: { access_token: 'access', token_type: 'unknown', expires_in: 3600 } });
        await expect(new OAuth2AuthenticationAdapter().refresh(provider, 'secret', 'refresh')).rejects.toThrow('invalid_response');
    });
    it('sanitizes token endpoint errors that would otherwise carry secret request config', async () => {
        jest.spyOn(axios, 'post').mockRejectedValue({ isAxiosError: true, config: { data: 'secret' }, response: { data: { error: 'invalid_grant', error_description: 'leaked secret' } } });
        await expect(new OAuth2AuthenticationAdapter().refresh(provider, 'secret', 'refresh')).rejects.toMatchObject({ reason: 'invalid_grant', message: 'invalid_grant' });
    });
    it('uses only an allowlisted userinfo endpoint and returns only the account identity', async () => {
        const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { sub: 'id', email: 'test@example.com', unexpected: 'private' } });
        await expect(new OAuth2AuthenticationAdapter().profile(provider, 'access')).resolves.toEqual({ id: 'id', name: 'test@example.com' });
        expect(get).toHaveBeenCalledWith(provider.profileUrl, expect.objectContaining({ maxRedirects: 0, headers: { Authorization: 'Bearer access' } }));
        await expect(new OAuth2AuthenticationAdapter().profile({ ...provider, profileUrl: 'https://evil.test' } as any, 'access')).rejects.toThrow('provider_error');
        expect(get).toHaveBeenCalledTimes(1);
    });
});
