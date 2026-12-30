import { ExternalConnectionProvider } from '../../../../entities/external-connection-provider.entity';
import { OAuth2AuthenticationAdapter } from '../../oauth2-authentication.adapter';
import { definition } from './definition';

export const trelloAccount = (data: any) => ({ id: data?.id, label: data?.fullName || data?.username });

/** Trello's own OAuth 2.0 clients, on Atlassian's authorization server. Unlike Jira there is no audience and no site. */
export class TrelloAuthenticationAdapter extends OAuth2AuthenticationAdapter {
    readonly capabilities = definition;
    protected readonly implicitBearer = true;
    protected authorizationParameters(p: ExternalConnectionProvider, uri: string, state: string, challenge: string) {
        return { ...super.authorizationParameters(p, uri, state, challenge), prompt: 'consent' };
    }
    protected async requestToken(p: ExternalConnectionProvider, secret: string, params: Record<string, string>) {
        return this.post(p.tokenUrl, this.tokenValues(p, secret, params), {}, true);
    }
    protected account(data: any) { return trelloAccount(data); }
}
