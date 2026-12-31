# Atlassian external authentication

Cloud 3LO JSON token exchange with API audience, rotating refresh, User Identity API and accessible resource discovery. Disconnect locally.

## API tokens

Tokens without scopes are sent with Basic authentication (account email and token) to the site stored on the connection, `https://<name>.atlassian.net`. The site must have Jira, because `/rest/api/3/myself` identifies the account. They run the `jira.*` operations; `atlassian.me` is for OAuth only. A connection is not tied to a project: `jira.projects.list` returns the projects its account can view.

Jira answers many reads anonymously (200, often empty) when it does not accept the token. `statusOf` in the execution policy detects this and reports a 401.

## Configuration and operator documentation

[definition.ts](definition.ts) is the authoritative provider preset, capabilities, developer-portal links and setup SOP displayed by the native SolidX editor. Do not duplicate endpoint or scope definitions in UI code.

[adapter.ts](adapter.ts) owns the provider-specific protocol details; shared transport and validation are in the parent OAuth2 adapter.

## Validation

Mocked provider transport and factory registration are covered by [Batch 1 authentication tests](../../batch-one-authentication.spec.ts), Google shared transport tests and the external-connection service tests. Live OAuth verification requires a development app, registered callback and consent. See [Batch 1 live checklist](../../../../../EXTERNAL_CONNECTIONS_BATCH_1.md).
