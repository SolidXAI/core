import { ProviderDefinition } from '../../interfaces';

export const definition: ProviderDefinition = {
    name: "Meta – Facebook", code: "facebook", description: "Facebook Login and Graph API user access", scopes: "public_profile", authorizationUrl: "https://www.facebook.com/v24.0/dialog/oauth", tokenUrl: "https://graph.facebook.com/v24.0/oauth/access_token", profileUrl: "https://graph.facebook.com/v24.0/me", baseUrl: "https://graph.facebook.com/v24.0/", revocationUrl: "",
    requiredScopes: ['public_profile'], pkce: false, refresh: 'none',
    unknownExpiry: false, rotatingRefresh: false,
    guide: {
        portal: "https://developers.facebook.com/apps/", portalLabel: "Meta for Developers",
    docs: "https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived/",
    create: "Create an app and select a use case that supports Facebook Login. Add Facebook Login for web, and complete the app's basic settings. In development mode, use an account with an app role or test user.",
    permissions: "Start with public_profile. Request additional Facebook Graph permissions only for the APIs you need; App Review and business verification may be required. This preset is for Facebook user grants, not Instagram, WhatsApp or Page tokens.",
    client: "In Facebook Login → Settings, enable web OAuth login and add the callback to Valid OAuth Redirect URIs. Copy App ID and App Secret from App settings → Basic.",
    lifecycle: "SolidX exchanges the initial token for a longer-lived user token. Facebook does not provide a standard refresh token; reconnect when access expires. Remove the app in Facebook settings to revoke access remotely.",
    callbackNote: "Meta may require HTTPS for your redirect URI and app domain. For local testing, use the exact registered HTTPS development endpoint if localhost is rejected.",

    },
};
