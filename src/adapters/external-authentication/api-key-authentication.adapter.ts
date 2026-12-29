import { BadRequestException } from '@nestjs/common';
import axios from 'axios';
import { ExternalConnectionProvider } from '../../entities/external-connection-provider.entity';
import { ApiKeyDefinition, ExternalAccount, ExternalResource, IExternalCredentialAdapter } from './interfaces';
import { ExternalOAuthError, transportOptions, validateExternalOAuthUrl } from './oauth2-authentication.adapter';

/** Sends one provider-issued key. The header and the address come from the definition, never from an administrator or user. */
export class ApiKeyAuthenticationAdapter implements IExternalCredentialAdapter {
    constructor(readonly definition: ApiKeyDefinition, private readonly account: (data: any) => { id: unknown; label: unknown }) {}

    /** The key goes into a header, so refuse anything that is not one printable word. */
    static validateSecret(value: unknown): string {
        if (typeof value !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(value)) throw new BadRequestException('Invalid key');
        return value;
    }
    headers(secret: string): Record<string, string> {
        return { [this.definition.header.name]: (this.definition.header.prefix ?? '') + ApiKeyAuthenticationAdapter.validateSecret(secret) };
    }
    async profile(_provider: ExternalConnectionProvider, secret: string): Promise<ExternalAccount> {
        try {
            const { data } = await axios.get(validateExternalOAuthUrl(this.definition.verify.url).toString(),
                { ...transportOptions, headers: { ...this.definition.verify.headers, ...this.headers(secret) } });
            const { id, label } = this.account(data);
            if (typeof id !== 'string' || !id || id.length > 255) throw new ExternalOAuthError('invalid_response');
            return { id, name: (typeof label === 'string' ? label : id).slice(0, 255) };
        } catch (error) {
            // Never rethrow the transport error: it carries the key in its request config.
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            throw new ExternalOAuthError(status === 401 || status === 403 ? 'invalid_grant' : 'provider_error');
        }
    }
    async resources(): Promise<ExternalResource[]> { return []; }
}
