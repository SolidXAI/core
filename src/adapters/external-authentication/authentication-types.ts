import type { ExternalConnection } from '../../entities/external-connection.entity';
import type { ExternalConnectionProvider } from '../../entities/external-connection-provider.entity';

/** How a connection proves itself to the third party. A provider allows one or more; a connection uses exactly one. */
export const OAUTH = 'oauth2_authorization_code';
/** One secret issued by the third party and sent with each request: an API key, personal access token or similar. */
export const API_KEY = 'api_key';
export const authenticationTypes = [OAUTH, API_KEY] as const;
export type ExternalAuthenticationType = typeof authenticationTypes[number];

export function isAuthenticationType(value: unknown): value is ExternalAuthenticationType {
    return authenticationTypes.includes(value as ExternalAuthenticationType);
}
/** Stored as a JSON array. Anything unreadable allows nothing. */
export const authenticationTypesTransformer = {
    to: (value?: ExternalAuthenticationType[]) => value === undefined || value === null ? value : JSON.stringify(value),
    from: (value?: string | null): ExternalAuthenticationType[] => {
        try { const list = JSON.parse(value); return Array.isArray(list) ? list.filter(isAuthenticationType) : []; } catch { return []; }
    },
};
export function allowsAuthentication(p: Pick<ExternalConnectionProvider, 'authenticationTypes'>, type: unknown) {
    return isAuthenticationType(type) && !!p?.authenticationTypes?.includes(type);
}
/** Whether this connection may be used now: its provider is active and still allows the connection's method. */
export function connectionMethodActive(p: ExternalConnectionProvider, c: Pick<ExternalConnection, 'authenticationType'>) {
    return !!p?.isActive && allowsAuthentication(p, c.authenticationType);
}
