# Slack external authentication

Slack OAuth v2 user grants (never bot grants), comma-separated user_scope and auth.test workspace/user identity. Refresh rotation when issued, disconnect locally.

## Configuration and operator documentation

[definition.ts](definition.ts) is the authoritative provider preset, capabilities, developer-portal links and setup SOP displayed by the native SolidX editor. Do not duplicate endpoint or scope definitions in UI code.

[adapter.ts](adapter.ts) owns the provider-specific protocol details; shared transport and validation are in the parent OAuth2 adapter.

## Validation

Mocked provider transport and factory registration are covered by [Batch 1 authentication tests](../../batch-one-authentication.spec.ts), Google shared transport tests and the external-connection service tests. Live OAuth verification requires a development app, registered callback and consent. See [Batch 1 live checklist](../../../../../EXTERNAL_CONNECTIONS_BATCH_1.md).
