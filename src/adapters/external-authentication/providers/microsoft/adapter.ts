import { OAuth2AuthenticationAdapter } from '../../oauth2-authentication.adapter';
import { definition } from './definition';

export class MicrosoftAuthenticationAdapter extends OAuth2AuthenticationAdapter {
    readonly capabilities = definition;

}
