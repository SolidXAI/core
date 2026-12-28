import { OAuth2AuthenticationAdapter } from '../../oauth2-authentication.adapter';
import { ExternalConnectionProvider } from '../../../../entities/external-connection-provider.entity';
import { definition } from './definition';

export class GoogleAuthenticationAdapter extends OAuth2AuthenticationAdapter {
    readonly capabilities = definition;
    protected authorizationParameters(p: ExternalConnectionProvider, uri: string, state: string, challenge: string) {
        return { ...super.authorizationParameters(p, uri, state, challenge), access_type: 'offline', prompt: 'consent' };
    }
}
