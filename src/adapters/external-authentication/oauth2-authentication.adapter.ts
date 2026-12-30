import { BadRequestException, Injectable } from '@nestjs/common';
import axios from 'axios';
import { providerDefinitions, validateProviderPolicy } from './provider-policy';
import { ExternalConnectionProvider } from '../../entities/external-connection-provider.entity';
import { ExternalOAuthTokens, IExternalAuthenticationAdapter, ProviderCapabilities, ExternalAccount, ExternalResource } from './interfaces';
export { ExternalOAuthTokens } from './interfaces';

export class ExternalOAuthError extends Error {
    constructor(readonly reason: 'invalid_grant' | 'provider_error' | 'invalid_response' | 'unknown_site') { super(reason); }
}
const grantErrors = ['invalid_grant', 'bad_refresh_token', 'invalid_refresh_token', 'token_revoked'];
/** Operator-controlled host allowlist. No redirects, userinfo, IP literals, ports, or proxies. */
export function validateExternalOAuthUrl(value: string): URL {
    let url: URL;
    try { url = new URL(value); } catch { throw new BadRequestException('Invalid external provider URL'); }
    const allowed = new Set(['gmail.googleapis.com', ...Object.values(providerDefinitions).flatMap(p =>
        [p.authorizationUrl, p.tokenUrl, p.profileUrl, p.baseUrl, p.revocationUrl].filter(Boolean).map(v => new URL(v).hostname)),
        ...(process.env.EXTERNAL_CONNECTION_ALLOWED_HOSTS || '').split(',').map(v => v.trim().toLowerCase()).filter(Boolean)]);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.search ||
        !allowed.has(url.hostname) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname))
        throw new BadRequestException('External provider URL is not on the configured HTTPS host allowlist');
    return url;
}
export const transportOptions = { timeout: 10000, maxRedirects: 0, proxy: false as const, maxContentLength: 65536 };

/** Generic OIDC implementation and overridable protocol primitives. No provider dispatch here. */
@Injectable()
export class OAuth2AuthenticationAdapter implements IExternalAuthenticationAdapter {
    readonly capabilities: ProviderCapabilities = { pkce: true, refresh: 'required', unknownExpiry: false, rotatingRefresh: false };
    protected readonly implicitBearer: boolean = false;
    validateConfiguration(provider: ExternalConnectionProvider) { validateProviderPolicy(provider); }
    protected authorizationParameters(provider: ExternalConnectionProvider, redirectUri: string, state: string, challenge: string): Record<string, string> {
        return { client_id: provider.clientId, redirect_uri: redirectUri, response_type: 'code', scope: provider.scopes, state,
            ...(this.capabilities.pkce ? { code_challenge: challenge, code_challenge_method: 'S256' } : {}) };
    }
    authorizationUrl(provider: ExternalConnectionProvider, redirectUri: string, state: string, challenge: string): string {
        this.validateConfiguration(provider);
        const url = validateExternalOAuthUrl(provider.authorizationUrl);
        for (const [key, value] of Object.entries(this.authorizationParameters(provider, redirectUri, state, challenge))) url.searchParams.set(key, value);
        return url.toString();
    }
    exchange(provider: ExternalConnectionProvider, secret: string, code: string, verifier: string, redirectUri: string) {
        return this.token(provider, secret, { grant_type: 'authorization_code', code, redirect_uri: redirectUri,
            ...(this.capabilities.pkce ? { code_verifier: verifier } : {}) });
    }
    refresh(provider: ExternalConnectionProvider, secret: string, refreshToken: string) {
        if (this.capabilities.refresh === 'none') throw new ExternalOAuthError('invalid_grant');
        return this.token(provider, secret, { grant_type: 'refresh_token', refresh_token: refreshToken });
    }
    protected tokenValues(provider: ExternalConnectionProvider, secret: string, params: Record<string, string>): Record<string, string> {
        return { ...params, client_id: provider.clientId, client_secret: secret };
    }
    protected async requestToken(provider: ExternalConnectionProvider, secret: string, params: Record<string, string>): Promise<any> {
        return this.post(provider.tokenUrl, this.tokenValues(provider, secret, params));
    }
    protected checkTokenError(data: any) {
        if (data?.error) throw new ExternalOAuthError(grantErrors.includes(data.error) ? 'invalid_grant' : 'provider_error');
    }
    protected async token(provider: ExternalConnectionProvider, secret: string, params: Record<string, string>): Promise<ExternalOAuthTokens> {
        this.validateConfiguration(provider);
        const data = await this.requestToken(provider, secret, params);
        this.checkTokenError(data);
        const expiry = data?.expires_in == null && this.capabilities.unknownExpiry ? null : Number(data?.expires_in);
        const tokenType = data?.token_type ?? (this.implicitBearer ? 'bearer' : undefined);
        if (typeof data?.access_token !== 'string' || !data.access_token || data.access_token.length > 65536 ||
            (data.refresh_token !== undefined && (typeof data.refresh_token !== 'string' || !data.refresh_token || data.refresh_token.length > 65536)) ||
            typeof tokenType !== 'string' || tokenType.toLowerCase() !== 'bearer' ||
            (expiry === null && data.refresh_token !== undefined) ||
            (params.grant_type === 'refresh_token' && this.capabilities.rotatingRefresh && !data.refresh_token) ||
            (expiry !== null && (!Number.isSafeInteger(expiry) || expiry <= 0 || expiry > 31536000)) ||
            (data.scope !== undefined && (typeof data.scope !== 'string' || data.scope.length > 8192)))
            throw new ExternalOAuthError('invalid_response');
        return { accessToken: data.access_token, refreshToken: data.refresh_token, expiresIn: expiry, scopes: data.scope?.replace(/,/g, ' ') };
    }
    headers(token: string) { return { Authorization: 'Bearer ' + token }; }
    protected bearerOptions(token: string, headers: Record<string, string> = {}) {
        return { ...transportOptions, headers: { Authorization: 'Bearer ' + token, ...headers } };
    }
    protected async requestProfile(provider: ExternalConnectionProvider, token: string): Promise<any> {
        return (await axios.get(validateExternalOAuthUrl(provider.profileUrl).toString(), this.bearerOptions(token))).data;
    }
    protected account(data: any): { id: unknown; label: unknown } { return { id: data?.sub, label: data?.email ?? data?.name }; }
    async profile(provider: ExternalConnectionProvider, token: string): Promise<ExternalAccount> {
        try {
            this.validateConfiguration(provider);
            const { id, label } = this.account(await this.requestProfile(provider, token));
            if (typeof id !== 'string' || !id || id.length > 255) throw new ExternalOAuthError('invalid_response');
            return { id, name: (typeof label === 'string' ? label : id).slice(0, 255) };
        } catch (error) {
            throw new ExternalOAuthError(axios.isAxiosError(error) && error.response?.status === 401 ? 'invalid_grant' : 'provider_error');
        }
    }
    async resources(_provider: ExternalConnectionProvider, _token: string): Promise<ExternalResource[]> { return []; }
    async revoke(provider: ExternalConnectionProvider, token: string, _secret?: string): Promise<void> {
        this.validateConfiguration(provider);
        if (!provider.revocationUrl) throw new ExternalOAuthError('provider_error');
        await this.post(provider.revocationUrl, { token });
    }
    protected async get(url: string, values: Record<string, string>) {
        try { return (await axios.get(validateExternalOAuthUrl(url).toString(), { ...transportOptions, params: values })).data; }
        catch { throw new ExternalOAuthError('provider_error'); }
    }
    protected async post(url: string, values: Record<string, string>, headers: Record<string, string> = {}, json = false): Promise<any> {
        try {
            return (await axios.post(validateExternalOAuthUrl(url).toString(), json ? values : new URLSearchParams(values).toString(), {
                headers: { 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded', ...headers }, ...transportOptions,
            })).data;
        } catch (error) {
            throw new ExternalOAuthError(axios.isAxiosError(error) && grantErrors.includes(error.response?.data?.error) ? 'invalid_grant' : 'provider_error');
        }
    }
}
