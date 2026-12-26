import { OAuth2AuthenticationAdapter } from '../../oauth2-authentication.adapter';
import { definition } from './definition';

export class LinkedinAuthenticationAdapter extends OAuth2AuthenticationAdapter {
    readonly capabilities = definition;
    protected readonly implicitBearer = true;
}
