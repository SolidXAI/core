import { ProviderDefinition } from '../../interfaces';

export const definition: ProviderDefinition = {
    name: "Slack", code: "slack", description: "Slack workspace user access", scopes: "users:read", authorizationUrl: "https://slack.com/oauth/v2/authorize", tokenUrl: "https://slack.com/api/oauth.v2.access", profileUrl: "https://slack.com/api/auth.test", baseUrl: "https://slack.com/api/", revocationUrl: "",
    requiredScopes: ['users:read'], pkce: false, refresh: 'optional',
    unknownExpiry: true, rotatingRefresh: true,
    guide: {
        portal: "https://api.slack.com/apps", portalLabel: "Slack API apps",
    docs: "https://docs.slack.dev/authentication/installing-with-oauth/",
    create: "Create New App → From scratch. Select a development workspace, name the app and create it.",
    permissions: "In OAuth & Permissions, add users:read under User Token Scopes (not Bot Token Scopes). Add only required user scopes. This integration stores the authorizing user's token, not the bot token.",
    client: "Under Redirect URLs add and save the callback. In Basic Information → App Credentials copy Client ID and Client Secret. Enable token rotation if required by your app policy; SolidX supports returned rotating user refresh tokens.",
    lifecycle: "SolidX verifies the workspace and user using auth.test. Rotation-enabled user grants can be refreshed; legacy user grants require reauthorization when invalid. Remove the app in Slack to revoke the remote grant.",
    callbackNote: "Slack requires HTTPS redirect URLs for distributed apps. Use the exact registered HTTPS development endpoint if localhost is rejected.",

    },
    apiKey: {
        label: "User OAuth token",
        header: { name: "Authorization", prefix: "Bearer " },
        verify: { url: "https://slack.com/api/auth.test" },
        guide: {
            url: "https://api.slack.com/apps", linkLabel: "Open Slack API apps",
            text: "Open your Slack app → OAuth & Permissions, add the user token scopes you need, then Install to Workspace (or Reinstall). Copy the User OAuth Token that starts with xoxp-. Do not use the Bot User OAuth Token (xoxb-).",
        },
    },
};
