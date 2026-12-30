import { BadRequestException } from '@nestjs/common';

const providerFields = ['name', 'slug', 'code', 'description', 'authenticationType', 'authenticationTypes', 'clientId', 'clientSecret', 'authorizationUrl', 'tokenUrl', 'revocationUrl', 'profileUrl', 'baseUrl', 'scopes', 'isActive'];
const connectionFields = ['name', 'slug', 'providerId', 'ownershipType', 'authenticationType', 'credentialFields', 'status', 'grantedScopes', 'externalAccountId', 'externalAccountName', 'lastConnectedAt', 'lastError'];

/** Only the native SolidX multipart form uses coercion; JSON API validation remains strict. */
export function externalFormInput(body: any, kind: 'provider' | 'connection', update: boolean) {
    const known = kind === 'provider' ? providerFields : connectionFields;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !known.includes(k) || typeof body[k] !== 'string')) {
        throw new BadRequestException('Invalid external connection form');
    }
    const writable = update ? (kind === 'provider' ? ['name', 'description', 'isActive'] : ['name'])
        : (kind === 'provider' ? providerFields : ['name', 'slug', 'providerId', 'ownershipType', 'authenticationType']);
    const result: Record<string, any> = {};
    for (const key of writable) if (Object.prototype.hasOwnProperty.call(body, key)) {
        const value = body[key];
        if (key === 'isActive') {
            if (!['true', 'false', ''].includes(value)) throw new BadRequestException('Invalid active flag');
            result[key] = value === 'true';
        } else if (key === 'authenticationTypes') {
            try { result[key] = JSON.parse(value); } catch { throw new BadRequestException('Invalid authentication types'); }
        } else if (key === 'description' || key === 'revocationUrl') result[key] = value || null;
        else result[key] = value;
    }
    return result;
}

/** A deployment-owned redirect; never accept a URL from an OAuth request. */
export function externalUiReturnUrl(connectionId?: number) {
    try {
        const url = new URL(process.env.EXTERNAL_CONNECTION_UI_RETURN_URL || '');
        if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) ||
            url.username || url.password || url.search || url.hash ||
            url.pathname !== '/admin/core/solid-core/external-connection/oauth-complete') return null;
        if (connectionId) url.searchParams.set('connectionId', String(connectionId));
        return url.toString();
    } catch { return null; }
}
