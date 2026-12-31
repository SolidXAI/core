import axios from 'axios';
import { OAuth2AuthenticationAdapter, validateExternalOAuthUrl } from '../../oauth2-authentication.adapter';
import { ExternalConnectionProvider } from '../../../../entities/external-connection-provider.entity';
import { definition } from './definition';

/** Shared by OAuth and personal access tokens, so both identify the same account the same way. */
export const githubAccount = (data: any) => ({ id: Number.isSafeInteger(data?.id) && data.id > 0 ? String(data.id) : data?.id, label: data?.login });

export class GithubAuthenticationAdapter extends OAuth2AuthenticationAdapter {
    readonly capabilities = definition;
    protected readonly implicitBearer = true;
    protected async requestToken(p: ExternalConnectionProvider, secret: string, params: Record<string, string>) {
        return this.post(p.tokenUrl, this.tokenValues(p, secret, params), { Accept: 'application/json' });
    }
    protected async requestProfile(p: ExternalConnectionProvider, token: string) {
        return (await axios.get(validateExternalOAuthUrl(p.profileUrl).toString(), this.bearerOptions(token, { Accept: 'application/vnd.github+json', 'User-Agent': 'SolidX' }))).data;
    }
    protected account(data: any) { return githubAccount(data); }
}
