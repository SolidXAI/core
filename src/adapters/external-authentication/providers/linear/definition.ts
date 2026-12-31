import { ProviderDefinition } from '../../interfaces';

/** Linear has one GraphQL address, so the account is identified with a query. */
export const viewerQuery = { query: '{ viewer { id name email organization { name } } }' };

export const definition: ProviderDefinition = {
    name: "Linear", code: "linear", description: "Linear issues, projects and teams", scopes: "read write",
    authorizationUrl: "https://linear.app/oauth/authorize", tokenUrl: "https://api.linear.app/oauth/token", profileUrl: "https://api.linear.app/graphql", baseUrl: "https://api.linear.app/", revocationUrl: "https://api.linear.app/oauth/revoke",
    requiredScopes: ['read'], pkce: true, refresh: 'required',
    unknownExpiry: false, rotatingRefresh: true,
    guide: {
        portal: "https://linear.app/settings/api/applications/new", portalLabel: "New Linear OAuth application",
        docs: "https://linear.app/developers/oauth-2-0-authentication",
        create: "Create an OAuth application in the Linear workspace you want to use.",
        permissions: "read is always needed. Add write to create and change issues, or only issues:create and comments:create to add new ones. Leave out admin.",
        client: "Add the callback URL and save. Copy the client ID and client secret.",
        lifecycle: "Access tokens last about a day and refresh tokens are replaced on every refresh. Each approval covers one workspace. Disconnecting also revokes the grant at Linear.",
    },
    apiKey: {
        label: "Personal API key",
        // Linear expects the key alone, without "Bearer".
        header: { name: "Authorization" },
        verify: { url: "https://api.linear.app/graphql", body: viewerQuery },
        guide: {
            url: "https://linear.app/settings/account/security", linkLabel: "Open Linear security settings",
            text: "In Linear, open Settings → Security & access and create a personal API key. Where Linear offers a choice, give it only the permissions and teams you need. The key works for one workspace.",
        },
    },
};
