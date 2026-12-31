import { BadRequestException, Injectable } from '@nestjs/common';
import { OAuth2AuthenticationAdapter } from '../adapters/external-authentication/oauth2-authentication.adapter';
import { IExternalAuthenticationAdapter, IExternalCredentialAdapter } from '../adapters/external-authentication/interfaces';
import { apiKeyAdapters, builtInAdapters } from '../adapters/external-authentication/providers';
import { API_KEY, OAUTH } from '../adapters/external-authentication/authentication-types';
import { ExternalConnection } from '../entities/external-connection.entity';
import { ExternalConnectionProvider } from '../entities/external-connection-provider.entity';

@Injectable()
export class ExternalAuthenticationAdapterFactory {
    constructor(private readonly oauth2: OAuth2AuthenticationAdapter) {}
    /** The provider's OAuth sign-in. */
    get(provider: ExternalConnectionProvider): IExternalAuthenticationAdapter {
        const adapter = Object.prototype.hasOwnProperty.call(builtInAdapters, provider.code) ? builtInAdapters[provider.code] : this.oauth2;
        adapter.validateConfiguration(provider);
        return adapter;
    }
    /** How this connection's stored credential is sent and checked. The connection decides, not the provider. */
    credential(provider: ExternalConnectionProvider, connection: Pick<ExternalConnection, 'authenticationType'>): IExternalCredentialAdapter {
        if (connection.authenticationType === OAUTH) return this.get(provider);
        if (connection.authenticationType === API_KEY && Object.prototype.hasOwnProperty.call(apiKeyAdapters, provider.code)) return apiKeyAdapters[provider.code];
        throw new BadRequestException('Unsupported external authentication type');
    }
}
