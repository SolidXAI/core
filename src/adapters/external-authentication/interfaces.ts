import { ExternalConnectionProvider } from '../../entities/external-connection-provider.entity';

export interface ExternalOAuthTokens {
    accessToken: string;
    refreshToken?: string;
    expiresIn: number | null;
    scopes?: string;
}
export interface ProviderCapabilities {
    pkce: boolean;
    refresh: 'required' | 'optional' | 'none';
    unknownExpiry: boolean;
    rotatingRefresh: boolean;
}
export interface ProviderGuideDefinition {
    portal: string; portalLabel: string; docs: string; create: string; permissions: string;
    client: string; lifecycle: string; callbackNote?: string; links?: { label: string; url: string }[];
    steps?: { title: string; text: string; links?: { label: string; url: string }[]; copies?: { label: string; value: string }[]; callback?: boolean; endpoints?: boolean; scopes?: boolean }[];
}
/** Values stored on the connection, by field name. Not secret. */
export type CredentialFields = Record<string, string>;
/** Something the user enters next to the key. */
export interface ApiKeyField {
    name: string; label: string;
    /** `site` is the customer's own host at the provider, and must end with `hostSuffix`. `identifier` is a public ID, such as an app's key. */
    type: 'site' | 'email' | 'identifier';
    hostSuffix?: string;
    placeholder?: string;
    /** Cannot change once a key has been verified with it. */
    fixed?: boolean;
}
/** Present only when SolidX can use a key or token issued by this provider. */
export interface ApiKeyDefinition {
    /** What the provider calls it, such as "Personal access token". */
    label: string;
    fields?: ApiKeyField[];
    /**
     * `basicUser` names the field that is the user name in Basic authentication; the key is the password.
     * `template` is for any other header that combines values: `{secret}` is the key, `{name}` an `identifier` field. Quote each value.
     */
    header: { name: string; prefix?: string; basicUser?: string; template?: string };
    /** Confirms the key and identifies its account. Must be on one of the provider's own hosts, or on `{name}` of a site field. */
    /** `body` makes it a POST, for GraphQL. */
    verify: { url: string; headers?: Record<string, string>; body?: Record<string, unknown> };
    guide: { url: string; linkLabel: string; text: string };
}
export interface ProviderDefinition extends ProviderCapabilities {
    name: string; code: string; description: string; scopes: string; requiredScopes: string[];
    authorizationUrl: string; tokenUrl: string; profileUrl: string; baseUrl: string; revocationUrl: string;
    guide: ProviderGuideDefinition;
    apiKey?: ApiKeyDefinition;
    configuration?: { endpointMode: "editable" | "tenant"; tenantDefault?: string; tenantLabel?: string };
}
export interface ExternalAccount { id: string; name: string }
export interface ExternalResource { id: string; name: string; url: string }
/** What every authentication method provides, whatever the credential is. */
export interface IExternalCredentialAdapter {
    /** Headers that authenticate one request. */
    headers(secret: string, fields?: CredentialFields | null): Record<string, string>;
    profile(provider: ExternalConnectionProvider, secret: string, fields?: CredentialFields | null): Promise<ExternalAccount>;
    resources(provider: ExternalConnectionProvider, secret: string): Promise<ExternalResource[]>;
}
/** The additional OAuth sign-in steps. */
export interface IExternalAuthenticationAdapter extends IExternalCredentialAdapter {
    readonly capabilities: ProviderCapabilities;
    validateConfiguration(provider: ExternalConnectionProvider): void;
    authorizationUrl(provider: ExternalConnectionProvider, redirectUri: string, state: string, challenge: string): string;
    exchange(provider: ExternalConnectionProvider, secret: string, code: string, verifier: string, redirectUri: string): Promise<ExternalOAuthTokens>;
    refresh(provider: ExternalConnectionProvider, secret: string, refreshToken: string): Promise<ExternalOAuthTokens>;
    revoke(provider: ExternalConnectionProvider, token: string, secret?: string): Promise<void>;
}
