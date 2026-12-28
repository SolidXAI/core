import { ProviderDefinition } from '../../interfaces';

export const definition: ProviderDefinition = {
    name: "LinkedIn", code: "linkedin", description: "LinkedIn member access", scopes: "openid profile email", authorizationUrl: "https://www.linkedin.com/oauth/v2/authorization", tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken", profileUrl: "https://api.linkedin.com/v2/userinfo", baseUrl: "https://api.linkedin.com/", revocationUrl: "",
    requiredScopes: ['openid', 'profile'], pkce: false, refresh: 'optional',
    unknownExpiry: false, rotatingRefresh: false,
    guide: {
        portal: "https://www.linkedin.com/developers/apps", portalLabel: "LinkedIn Developers",
    docs: "https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow",
    create: "Create an app, associate it with your LinkedIn Page, provide app details, and verify the association when requested.",
    permissions: "In Products, request Sign In with LinkedIn using OpenID Connect. Check the Auth tab for openid, profile and email. Other LinkedIn APIs require separate products and approval.",
    client: "Open Auth → OAuth 2.0 settings, add the exact Authorized redirect URL, and copy Client ID and Primary Client Secret.",
    lifecycle: "Only eligible approved apps receive programmatic refresh tokens. SolidX uses one if returned; otherwise reconnect when the token expires.",

    },
};
