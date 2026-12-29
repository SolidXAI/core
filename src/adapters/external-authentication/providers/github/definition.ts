import { ProviderDefinition } from '../../interfaces';

export const definition: ProviderDefinition = {
    name: "GitHub", code: "github", description: "GitHub delegated user access", scopes: "read:user offline_access", authorizationUrl: "https://github.com/login/oauth/authorize", tokenUrl: "https://github.com/login/oauth/access_token", profileUrl: "https://api.github.com/user", baseUrl: "https://api.github.com/", revocationUrl: "",
    requiredScopes: [], pkce: true, refresh: 'optional',
    unknownExpiry: true, rotatingRefresh: true,
    guide: {
        portal: "https://github.com/settings/developers", portalLabel: "GitHub Developer settings",
    docs: "https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps",
    create: "Choose OAuth Apps → New OAuth App. Enter application name, homepage URL and the authorization callback URL. For a GitHub App, configure user authorization on installation and callback URL, with expiring user tokens enabled; not installation-only credentials.",
    permissions: "For an OAuth App start with read:user and offline_access to opt in to expiring tokens. Newly registered apps from January 5, 2027 use expiring tokens. For a GitHub App, configure the required account/repository permissions in GitHub; GitHub App grants are permission-based, not OAuth App scopes. Authorize only the repositories needed.",
    client: "Register the app, copy Client ID and generate a client secret. GitHub App user authorization uses the same web flow endpoints; do not paste an App ID, private key or installation token.",
    lifecycle: "Expiring grants use the returned refresh token. Legacy non-expiring OAuth tokens have no expiry or refresh; disconnect locally or revoke the authorized application in GitHub settings.",

    },
    apiKey: {
        label: "Personal access token",
        header: { name: "Authorization", prefix: "Bearer " },
        verify: { url: "https://api.github.com/user", headers: { Accept: "application/vnd.github+json", "User-Agent": "SolidX" } },
        guide: {
            url: "https://github.com/settings/personal-access-tokens/new", linkLabel: "Create a GitHub token",
            text: "In GitHub, open Settings → Developer settings → Personal access tokens → Fine-grained tokens and generate a token. Give it access only to the repositories and permissions you need, and set an expiry date.",
        },
    },
};
