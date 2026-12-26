import { ProviderDefinition } from '../../interfaces';

export const definition: ProviderDefinition = {
    name: "Microsoft", code: "microsoft", description: "Microsoft Graph delegated access", scopes: "openid profile email offline_access User.Read", authorizationUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize", tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token", profileUrl: "https://graph.microsoft.com/oidc/userinfo", baseUrl: "https://graph.microsoft.com/", revocationUrl: "",
    requiredScopes: ['openid', 'offline_access'], pkce: true, refresh: 'required',
    unknownExpiry: false, rotatingRefresh: false,
    configuration: { endpointMode: "tenant", tenantDefault: "common", tenantLabel: "Microsoft tenant (common, organizations, consumers or tenant ID)" },
    guide: {
        portal: "https://entra.microsoft.com/", portalLabel: "Microsoft Entra admin center",
    docs: "https://learn.microsoft.com/en-us/graph/auth-v2-user",
    create: "Go to Identity → Applications → App registrations → New registration. Name the application SolidX External Connections. Choose supported account types: organizational and personal accounts for common, organizational accounts for organizations, or single tenant for a directory tenant ID.",
    permissions: "Under API permissions → Add a permission → Microsoft Graph → Delegated permissions, add User.Read and the OpenID permissions. Request offline_access for the refresh grant. Grant admin consent if your organization's policy requires it.",
    client: "Authentication → Add a platform → Web. After registering the callback, copy Application (client) ID from Overview. In Certificates & secrets → Client secrets → New client secret, copy the Value (not Secret ID).",
    lifecycle: "Microsoft supports refresh tokens and may rotate them. A tenant consent policy can block access; use the matching tenant in both endpoints.",

    },
};
