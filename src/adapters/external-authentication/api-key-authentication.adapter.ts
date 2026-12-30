import { BadRequestException } from '@nestjs/common';
import axios from 'axios';
import { ExternalConnectionProvider } from '../../entities/external-connection-provider.entity';
import { credentialFields } from './credential-fields';
import { ApiKeyDefinition, CredentialFields, ExternalAccount, ExternalResource, IExternalCredentialAdapter } from './interfaces';
import { ExternalOAuthError, transportOptions, validateExternalOAuthUrl } from './oauth2-authentication.adapter';

/** Sends one provider-issued key. The header and the address come from the definition. A user may only name their site under the provider's domain. */
export class ApiKeyAuthenticationAdapter implements IExternalCredentialAdapter {
    constructor(readonly definition: ApiKeyDefinition, private readonly account: (data: any) => { id: unknown; label: unknown }) {}

    /** The key goes into a header, so refuse anything that is not one printable word. */
    static validateSecret(value: unknown): string {
        if (typeof value !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(value)) throw new BadRequestException('Invalid key');
        return value;
    }
    headers(secret: string, fields?: CredentialFields | null): Record<string, string> {
        const { name, prefix = '', basicUser, template } = this.definition.header, key = ApiKeyAuthenticationAdapter.validateSecret(secret);
        if (template) {
            // The provider could never have issued such a key, and it would end the quoted value early.
            if (/["\\]/.test(key)) throw new ExternalOAuthError('invalid_grant');
            const values: Record<string, string> = { ...credentialFields(this.definition, fields), secret: key };
            return { [name]: template.replace(/\{(\w+)\}/g, (_, field) => values[field]) };
        }
        return { [name]: basicUser ? 'Basic ' + Buffer.from(credentialFields(this.definition, fields)[basicUser] + ':' + key).toString('base64') : prefix + key };
    }
    /** A site is checked against its suffix; any other address against the host allowlist. */
    private verifyUrl(fields?: CredentialFields | null): string {
        const { url } = this.definition.verify, field = this.definition.fields?.find(f => f.type === 'site' && url.startsWith(`https://{${f.name}}/`));
        return field ? url.replace(`{${field.name}}`, credentialFields(this.definition, fields)[field.name]) : validateExternalOAuthUrl(url).toString();
    }
    async profile(_provider: ExternalConnectionProvider, secret: string, fields?: CredentialFields | null): Promise<ExternalAccount> {
        try {
            const { headers, body } = this.definition.verify, url = this.verifyUrl(fields);
            const options = { ...transportOptions, headers: { ...headers, ...this.headers(secret, fields) } };
            const { data } = await (body ? axios.post(url, body, options) : axios.get(url, options));
            const { id, label } = this.account(data);
            if (typeof id !== 'string' || !id || id.length > 255) throw new ExternalOAuthError('invalid_response');
            return { id, name: (typeof label === 'string' ? label : id).slice(0, 255) };
        } catch (error) {
            if (error instanceof ExternalOAuthError) throw error;
            // Never rethrow the transport error: it carries the key in its request config.
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            if (status === 404 && this.definition.fields?.some(f => f.type === 'site')) throw new ExternalOAuthError('unknown_site');
            throw new ExternalOAuthError(status === 401 || status === 403 ? 'invalid_grant' : 'provider_error');
        }
    }
    async resources(): Promise<ExternalResource[]> { return []; }
}
