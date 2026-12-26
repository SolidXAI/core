import { BadRequestException, Injectable } from '@nestjs/common';
import { OAuth2AuthenticationAdapter } from '../adapters/external-authentication/oauth2-authentication.adapter';
import { IExternalAuthenticationAdapter } from '../adapters/external-authentication/interfaces';
import { builtInAdapters } from '../adapters/external-authentication/providers';
import { ExternalConnectionProvider } from '../entities/external-connection-provider.entity';

@Injectable()
export class ExternalAuthenticationAdapterFactory {
    constructor(private readonly oauth2: OAuth2AuthenticationAdapter) {}
    get(provider: ExternalConnectionProvider): IExternalAuthenticationAdapter {
        if (provider.authenticationType !== 'oauth2_authorization_code') throw new BadRequestException('Unsupported external authentication type');
        const adapter = Object.prototype.hasOwnProperty.call(builtInAdapters, provider.code) ? builtInAdapters[provider.code] : this.oauth2;
        adapter.validateConfiguration(provider);
        return adapter;
    }
}
