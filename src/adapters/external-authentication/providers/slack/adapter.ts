import axios from 'axios';
import { OAuth2AuthenticationAdapter, ExternalOAuthError, validateExternalOAuthUrl } from '../../oauth2-authentication.adapter';
import { ExternalConnectionProvider } from '../../../../entities/external-connection-provider.entity';
import { definition } from './definition';

/** auth.test identifies the user behind a user token. Bot tokens report a bot_id and are refused. */
export const slackAccount = (data: any) => data?.ok === true && data.team_id && data.user_id && !data.bot_id
    ? { id: data.team_id + ':' + data.user_id, label: (data.user ?? data.user_id) + ' @ ' + (data.team ?? data.team_id) }
    : { id: undefined, label: undefined };

export class SlackAuthenticationAdapter extends OAuth2AuthenticationAdapter {
    readonly capabilities = definition;
    protected authorizationParameters(p: ExternalConnectionProvider, uri: string, state: string, challenge: string) {
        const params = super.authorizationParameters(p, uri, state, challenge); delete params.scope;
        return { ...params, user_scope: p.scopes.trim().split(/\s+/).join(',') };
    }
    protected async requestToken(p: ExternalConnectionProvider, secret: string, params: Record<string, string>) {
        const response = await super.requestToken(p, secret, params); this.checkTokenError(response);
        if (response?.ok !== true) throw new ExternalOAuthError('provider_error');
        const data = params.grant_type === 'authorization_code' ? response.authed_user : response;
        if (data?.token_type !== 'user') throw new ExternalOAuthError('invalid_response');
        return { ...data, token_type: 'bearer' };
    }
    protected async requestProfile(p: ExternalConnectionProvider, token: string) {
        return (await axios.post(validateExternalOAuthUrl(p.profileUrl).toString(), '', this.bearerOptions(token))).data;
    }
    protected account(data: any) {
        if (data?.ok !== true || !data.team_id || !data.user_id || data.bot_id) throw new ExternalOAuthError('invalid_response');
        return { id: data.team_id + ':' + data.user_id, label: (data.user ?? data.user_id) + ' @ ' + (data.team ?? data.team_id) };
    }
}
