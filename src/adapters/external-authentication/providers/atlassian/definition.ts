import { ProviderDefinition } from '../../interfaces';

export const definition: ProviderDefinition = {
    name: "Atlassian", code: "atlassian", description: "Atlassian Cloud delegated access (Jira / Confluence)", scopes: "read:me offline_access read:jira-user", authorizationUrl: "https://auth.atlassian.com/authorize", tokenUrl: "https://auth.atlassian.com/oauth/token", profileUrl: "https://api.atlassian.com/me", baseUrl: "https://api.atlassian.com/", revocationUrl: "",
    requiredScopes: ['read:me', 'offline_access'], pkce: false, refresh: 'required',
    unknownExpiry: false, rotatingRefresh: true,
    guide: {
        portal: "https://developer.atlassian.com/console/myapps/", portalLabel: "Atlassian Developer Console",
    docs: "https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/",
    create: "Create → OAuth 2.0 integration, name it and accept the developer terms. Keep the initial app private for development.",
    permissions: "Under Permissions add User Identity API (read:me) and Jira API (read:jira-user). Add Confluence API and its scopes only when needed. offline_access requests rotating refresh tokens. Match the scope list here to the permissions configured.",
    client: "Under Authorization, configure OAuth 2.0 (3LO) and enter the callback. Under Settings copy Client ID and Secret. Set distribution to sharing only when you intend others to authorize it.",
    lifecycle: "SolidX exchanges JSON requests, uses rotating refresh tokens and discovers accessible Jira/Confluence sites during Test connection. API calls will need the returned cloud ID.",

    },
};
