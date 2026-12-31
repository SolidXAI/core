# Provider operations

Each folder lists what SolidX may call on one provider. Anything not listed is refused for everyone, including Admins.

To add an operation, add an `op(...)` line to the provider's API:

    op('gmail.labels.list', 'GET', '/gmail/v1/users/me/labels', 'read', scopes, ['allowedQueryParameter'])

- `read` or `write` decides whether the caller needs `consume:read` or `consume:write`. Choose it by what the call does, not by its HTTP method.
- `scopes`: any one of them is enough. An empty list leaves the check to the provider.
- A new operation is available at once to everyone who already holds the matching permission, if the grant has the scope.
- Callers send the operation's name, and in `params` a value for each `:name` in its path:
  `{"operation": "gmail.messages.get", "params": {"id": "18c2f0ab91"}}`. SolidX builds and encodes the address.
- A parameter is always one path segment. It may contain letters, digits and `. _ ~ = + @ : -`, so IDs like `AAMk...=` and `next.js` work. `/`, `%`, `?`, `#`, spaces and dot-only values are refused.
- Names are part of the public contract. Renaming an operation breaks its callers.

To add a provider, create `<code>/index.ts` exporting a `ProviderExecution` and register it in `index.ts` under the code used for sign-in. When a provider has several services or many operations, give each its own file, as `google`, `atlassian` and `trello` do. Its optional `headers`, `isApplicationError`, `statusOf` and `forbiddenCode` hold what is particular to that provider. For a GraphQL API, write the document in the operation and let `toBody` fill in the variables, as `linear` does; never accept a query from the caller. Rules that apply to every provider stay in `../policy.ts` and `../transport.ts`.
