# Linear external authentication

- **Personal API key:** sent alone in `Authorization`, without `Bearer`.
- **OAuth:** PKCE, comma-separated scopes, rotating refresh and remote revocation.

Both identify the same Linear user with a GraphQL `viewer` query and run the same operations. A user, and so a connection, belongs to one workspace.

[definition.ts](definition.ts) holds the preset and setup guide shown in the editor. [adapter.ts](adapter.ts) holds the protocol details.
