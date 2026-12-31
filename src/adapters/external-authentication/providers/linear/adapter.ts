import axios from 'axios';
import { ExternalConnectionProvider } from '../../../../entities/external-connection-provider.entity';
import { OAuth2AuthenticationAdapter, validateExternalOAuthUrl } from '../../oauth2-authentication.adapter';
import { definition, viewerQuery } from './definition';

/** A Linear user ID belongs to one workspace, so it also tells workspaces apart. */
export const linearAccount = (response: any) => {
    const viewer = response?.data?.viewer, workspace = viewer?.organization?.name;
    return { id: viewer?.id, label: viewer?.name && workspace ? viewer.name + ' @ ' + workspace : viewer?.name ?? viewer?.email };
};

export class LinearAuthenticationAdapter extends OAuth2AuthenticationAdapter {
    readonly capabilities = definition;
    protected authorizationParameters(p: ExternalConnectionProvider, uri: string, state: string, challenge: string) {
        // Consent is asked every time, so that reconnecting can choose another workspace.
        return { ...super.authorizationParameters(p, uri, state, challenge), scope: p.scopes.trim().split(/\s+/).join(','), prompt: 'consent' };
    }
    protected async requestToken(p: ExternalConnectionProvider, secret: string, params: Record<string, string>) {
        const data = await super.requestToken(p, secret, params);
        // Applications created before December 2023 receive a list.
        return Array.isArray(data?.scope) ? { ...data, scope: data.scope.join(' ') } : data;
    }
    protected async requestProfile(p: ExternalConnectionProvider, token: string) {
        return (await axios.post(validateExternalOAuthUrl(p.profileUrl).toString(), viewerQuery, this.bearerOptions(token))).data;
    }
    protected account(data: any) { return linearAccount(data); }
}
