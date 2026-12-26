import axios from 'axios';
import { OAuth2AuthenticationAdapter, ExternalOAuthError, validateExternalOAuthUrl } from '../../oauth2-authentication.adapter';
import { ExternalConnectionProvider } from '../../../../entities/external-connection-provider.entity';
import { definition } from './definition';

export class AtlassianAuthenticationAdapter extends OAuth2AuthenticationAdapter {
    readonly capabilities = definition;
    protected readonly implicitBearer = true;
    protected authorizationParameters(p: ExternalConnectionProvider, uri: string, state: string, challenge: string) {
        return { ...super.authorizationParameters(p, uri, state, challenge), audience: 'api.atlassian.com', prompt: 'consent' };
    }
    protected async requestToken(p: ExternalConnectionProvider, secret: string, params: Record<string, string>) {
        return this.post(p.tokenUrl, this.tokenValues(p, secret, params), {}, true);
    }
    protected account(data: any) { return { id: data?.account_id, label: data?.name ?? data?.email }; }
    async resources(p: ExternalConnectionProvider, token: string) {
        this.validateConfiguration(p);
        try {
            const { data } = await axios.get(validateExternalOAuthUrl('https://api.atlassian.com/oauth/token/accessible-resources').toString(), this.bearerOptions(token, { Accept: 'application/json' }));
            if (!Array.isArray(data)) throw new ExternalOAuthError('invalid_response');
            return data.slice(0, 100).filter(r => typeof r?.id === 'string' && typeof r.name === 'string' && typeof r.url === 'string').map(r => ({
                id: r.id.slice(0, 255), name: r.name.slice(0, 255), url: r.url.slice(0, 2048),
            }));
        } catch { throw new ExternalOAuthError('provider_error'); }
    }
}
