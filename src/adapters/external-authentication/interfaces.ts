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
export interface ProviderDefinition extends ProviderCapabilities {
    name: string; code: string; description: string; scopes: string; requiredScopes: string[];
    authorizationUrl: string; tokenUrl: string; profileUrl: string; baseUrl: string; revocationUrl: string;
    guide: ProviderGuideDefinition;
    configuration?: { endpointMode: "editable" | "tenant"; tenantDefault?: string; tenantLabel?: string };
}
export interface ExternalAccount { id: string; name: string }
export interface ExternalResource { id: string; name: string; url: string }
export interface IExternalAuthenticationAdapter {
    readonly capabilities: ProviderCapabilities;
    validateConfiguration(provider: ExternalConnectionProvider): void;
    authorizationUrl(provider: ExternalConnectionProvider, redirectUri: string, state: string, challenge: string): string;
    exchange(provider: ExternalConnectionProvider, secret: string, code: string, verifier: string, redirectUri: string): Promise<ExternalOAuthTokens>;
    refresh(provider: ExternalConnectionProvider, secret: string, refreshToken: string): Promise<ExternalOAuthTokens>;
    profile(provider: ExternalConnectionProvider, token: string): Promise<ExternalAccount>;
    revoke(provider: ExternalConnectionProvider, token: string, secret?: string): Promise<void>;
    resources(provider: ExternalConnectionProvider, token: string): Promise<ExternalResource[]>;
}
