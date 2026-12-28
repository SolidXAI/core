import { ProviderDefinition } from '../../interfaces';

export const definition: ProviderDefinition = {
    name: "Google", code: "google", description: "Google OAuth 2.0 provider for managed external service connections", scopes: "openid email profile", authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", revocationUrl: "https://oauth2.googleapis.com/revoke", profileUrl: "https://openidconnect.googleapis.com/v1/userinfo", baseUrl: "https://www.googleapis.com/",
    requiredScopes: ['openid'], pkce: true, refresh: 'required',
    unknownExpiry: false, rotatingRefresh: false,
    configuration: { endpointMode: "editable" },
    guide: {
    portal: "https://console.cloud.google.com/", portalLabel: "Google Cloud Console",
    docs: "https://developers.google.com/identity/protocols/oauth2/web-server",
    create: "Create a new Google Cloud project named SolidX External Connections Dev. Keep it separate from your IAM login project. In Google Auth Platform → Branding, select Get Started; set app name, support email and contact email, and accept the policy if you agree.",
    permissions: "Open Audience and select External; leave the project in Testing and add the account under Test users. Under Data Access, add openid, userinfo.email and userinfo.profile. Gmail and Drive APIs are not needed for the initial test.",
    client: "Open Clients → Create client → Web application. Enter SolidX External Connections - Local Development. Leave Authorized JavaScript origins empty. Add the exact backend redirect URI under Authorized redirect URIs, then copy Client ID and Client Secret.",
    lifecycle: "Google requires a refresh token for managed offline access. Use Test, Refresh and Revoke after consent.",
    steps: [
      { title: "Create a Google Cloud project", text: "In the project selector, choose New Project, name it and create it. Select the new project. Keep this development project separate from your SolidX IAM login project.", links: [{ label: "Google Cloud Console", url: "https://console.cloud.google.com/" }], copies: [{ label: "project name", value: "SolidX External Connections Dev" }] },
      { title: "Configure OAuth consent", text: "In Branding, click Get Started. Enter SolidX External Connections as the app name, your Google email as support email, choose External, and enter your contact email. Review the Google user data policy, accept if you agree, and create the configuration.", links: [{ label: "Google Auth Platform → Branding", url: "https://console.cloud.google.com/auth/branding" }], copies: [{ label: "app name", value: "SolidX External Connections" }] },
      { title: "Set audience and test users", text: "Keep the app in Testing, select External and add the Google account you will connect under Test users. You do not need to publish the app.", links: [{ label: "Audience", url: "https://console.cloud.google.com/auth/audience" }] },
      { title: "Configure data access", text: "In Data Access, click Add or remove scopes. Select the following basic account scopes and save. Gmail and Drive APIs are not required for this initial test.", links: [{ label: "Data Access", url: "https://console.cloud.google.com/auth/scopes" }], copies: [{ label: "OpenID scope", value: "openid" }, { label: "email scope", value: "https://www.googleapis.com/auth/userinfo.email" }, { label: "profile scope", value: "https://www.googleapis.com/auth/userinfo.profile" }], scopes: true },
      { title: "Create an OAuth client", text: "Select Create client and choose Web application. Leave Authorized JavaScript origins empty. Add the exact backend callback under Authorized redirect URIs. Localhost HTTP is allowed for local development; use HTTPS in production.", links: [{ label: "Clients", url: "https://console.cloud.google.com/auth/clients" }], copies: [{ label: "OAuth client name", value: "SolidX External Connections - Local Development" }], callback: true },
      { title: "Copy credentials and save", text: "Copy Client ID and Client Secret into the form. Google shows the full secret at creation; store it securely. Do not share secrets in screenshots or chat. Compare the prefilled endpoints to the discovery document, save the provider, create a personal connection, and complete consent.", links: [{ label: "OpenID discovery document", url: "https://accounts.google.com/.well-known/openid-configuration" }], endpoints: true },
    ],
    },
};
