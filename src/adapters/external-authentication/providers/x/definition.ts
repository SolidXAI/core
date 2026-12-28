import { ProviderDefinition } from '../../interfaces';

export const definition: ProviderDefinition = {
    name: "X", code: "x", description: "X API delegated user access", scopes: "tweet.read users.read offline.access", authorizationUrl: "https://x.com/i/oauth2/authorize", tokenUrl: "https://api.x.com/2/oauth2/token", profileUrl: "https://api.x.com/2/users/me", baseUrl: "https://api.x.com/2/", revocationUrl: "https://api.x.com/2/oauth2/revoke",
    requiredScopes: ['tweet.read', 'users.read', 'offline.access'], pkce: true, refresh: 'required',
    unknownExpiry: false, rotatingRefresh: true,
    guide: {
        portal: "https://console.x.com/", portalLabel: "X Developer Console",
    docs: "https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token",
    create: "Create or select a project and app in the developer console. Enable user authentication settings and select a confidential Web App type (not Native App).",
    permissions: "Enable the app permissions appropriate to your use case, starting with Read. Request tweet.read, users.read and offline.access. API access and billing depend on your X developer plan.",
    client: "Set the callback/redirect URI and required website URL in User authentication settings. Copy the OAuth 2.0 Client ID and Client Secret, not the OAuth 1.0 API keys.",
    lifecycle: "SolidX uses PKCE and confidential-client authentication, and requests offline.access for refresh tokens.",

    },
};
