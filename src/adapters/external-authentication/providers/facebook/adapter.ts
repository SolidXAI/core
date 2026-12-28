import { OAuth2AuthenticationAdapter, ExternalOAuthError } from '../../oauth2-authentication.adapter';
import { ExternalConnectionProvider } from '../../../../entities/external-connection-provider.entity';
import { definition } from './definition';

export class FacebookAuthenticationAdapter extends OAuth2AuthenticationAdapter {
    readonly capabilities = definition;
    protected authorizationParameters(p: ExternalConnectionProvider, uri: string, state: string, challenge: string) {
        return { ...super.authorizationParameters(p, uri, state, challenge), scope: p.scopes.trim().split(/\s+/).join(',') };
    }
    protected async requestToken(p: ExternalConnectionProvider, secret: string, params: Record<string, string>) {
        if (params.grant_type !== 'authorization_code') throw new ExternalOAuthError('invalid_grant');
        const values = this.tokenValues(p, secret, params); delete values.grant_type;
        const initial = await this.get(p.tokenUrl, values); this.checkTokenError(initial);
        if (typeof initial?.access_token !== 'string' || !initial.access_token) throw new ExternalOAuthError('invalid_response');
        return this.get(p.tokenUrl, { grant_type: 'fb_exchange_token', client_id: p.clientId, client_secret: secret, fb_exchange_token: initial.access_token });
    }
    protected account(data: any) { return { id: data?.id, label: data?.name }; }
}
