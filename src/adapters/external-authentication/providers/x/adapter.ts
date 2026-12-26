import { OAuth2AuthenticationAdapter, ExternalOAuthError } from '../../oauth2-authentication.adapter';
import { ExternalConnectionProvider } from '../../../../entities/external-connection-provider.entity';
import { definition } from './definition';

export class XAuthenticationAdapter extends OAuth2AuthenticationAdapter {
    readonly capabilities = definition;
    private basic(p: ExternalConnectionProvider, secret: string) {
        return { Authorization: 'Basic ' + Buffer.from(p.clientId + ':' + secret).toString('base64') };
    }
    protected async requestToken(p: ExternalConnectionProvider, secret: string, params: Record<string, string>) {
        const values = this.tokenValues(p, secret, params); delete values.client_secret;
        return this.post(p.tokenUrl, values, this.basic(p, secret));
    }
    protected account(data: any) { return { id: data?.data?.id, label: data?.data?.username }; }
    async revoke(p: ExternalConnectionProvider, token: string, secret?: string) {
        this.validateConfiguration(p);
        if (!p.revocationUrl || !secret) throw new ExternalOAuthError('provider_error');
        await this.post(p.revocationUrl, { token, client_id: p.clientId }, this.basic(p, secret));
    }
}
