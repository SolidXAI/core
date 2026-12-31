# Trello external authentication

Trello is a separate provider because it does not share a sign-in with Jira: Atlassian API tokens and Jira OAuth apps do not work on it.

- **API token:** a Trello API key (not secret, stored in `credentialFields`) and a token (secret), sent together in one `Authorization: OAuth ...` header.
- **OAuth:** Trello's own OAuth 2.0 clients with PKCE, JSON token exchange and rotating refresh. Disconnect locally.

Both methods identify the same Trello member and run the same operations.

[definition.ts](definition.ts) holds the preset and setup guide shown in the editor. [adapter.ts](adapter.ts) holds the protocol details.
