import { ProviderDefinition } from '../../interfaces';

export const definition: ProviderDefinition = {
    name: "Trello", code: "trello", description: "Trello boards, lists and cards", scopes: "read:member:trello read:board:trello write:board:trello offline_access",
    authorizationUrl: "https://auth.atlassian.com/authorize", tokenUrl: "https://auth.atlassian.com/oauth/token", profileUrl: "https://api.trello.com/1/members/me", baseUrl: "https://api.trello.com/", revocationUrl: "",
    requiredScopes: ['read:member:trello', 'offline_access'], pkce: true, refresh: 'required',
    unknownExpiry: false, rotatingRefresh: true,
    guide: {
        portal: "https://trello.com/apps/admin", portalLabel: "Trello app administration",
        docs: "https://developer.atlassian.com/cloud/trello/guides/rest-api/oauth-2-client-configuration/",
        create: "Create an app, or open an existing one, and go to its OAuth 2.0 tab. This is not the Atlassian Developer Console used for Jira.",
        permissions: "Select the scopes listed here. offline_access is not shown there; SolidX requests it to receive refresh tokens. Leave out write:board:trello for read-only access.",
        client: "Set the security type to confidential, add the callback URL and save. Copy the client ID and secret.",
        lifecycle: "Access tokens last about an hour and refresh tokens are replaced on every refresh. The OAuth client of a Power-Up is limited to one workspace per approval.",
    },
    apiKey: {
        label: "API token",
        fields: [{ name: "apiKey", label: "API key", type: "identifier", placeholder: "From the Trello Auth tab" }],
        header: { name: "Authorization", template: 'OAuth oauth_consumer_key="{apiKey}", oauth_token="{secret}"' },
        verify: { url: "https://api.trello.com/1/members/me", headers: { Accept: "application/json" } },
        guide: {
            url: "https://trello.com/apps/admin", linkLabel: "Open Trello app administration",
            text: "Open your app, go to Trello Auth and generate an API key. Then follow the Token link next to it and allow access. An Atlassian API token, as used for Jira, does not work here. The token can do everything it was allowed to do in your Trello account.",
        },
    },
};
