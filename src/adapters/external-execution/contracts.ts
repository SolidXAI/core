import type { ExternalAuthenticationType } from '../external-authentication/authentication-types';
import type { ExternalConnection } from '../../entities/external-connection.entity';

export type ExternalHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
export type ExternalQueryValue = string | number | boolean;
export interface ExternalExecutionRequest {
    connectionId: number;
    /** Name of an operation the provider allows, such as `gmail.messages.get`. */
    operation: string;
    /** A value for each `:name` in the operation's path. SolidX builds and encodes the address. */
    params?: Record<string, string | number>;
    query?: Record<string, ExternalQueryValue | ExternalQueryValue[]>;
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
    correlationId?: string;
}
export type ExternalExecutionErrorCode = 'CONNECTION_NOT_FOUND' | 'PERMISSION_DENIED' | 'PROVIDER_DISABLED' |
    /** The request itself is wrong, such as a missing parameter. */
    'INVALID_REQUEST' |
    'CONNECTION_NOT_READY' | 'REAUTHORIZATION_REQUIRED' | 'INSUFFICIENT_SCOPE' |
    'DESTINATION_NOT_ALLOWED' | 'OPERATION_NOT_ALLOWED' | 'RATE_LIMIT_EXCEEDED' |
    /** The provider's API is not enabled for the OAuth app. */
    'PROVIDER_API_DISABLED' |
    /** The provider refused the request without a reason we recognise. */
    'PROVIDER_ACCESS_DENIED' |
    'REQUEST_TIMEOUT' | 'RESPONSE_TOO_LARGE' | 'PROVIDER_ERROR' | 'EXECUTION_OUTCOME_UNKNOWN';
export interface ExternalExecutionResponse<T = unknown> {
    executionId: string; connectionId: number; providerCode: string; operation: string;
    ok: boolean; status: number | null; durationMs: number; headers: Record<string, string>;
    data?: T; error?: { code: ExternalExecutionErrorCode; message: string; retryable: boolean; retryAfterMs?: number };
}
export interface ExternalOperation {
    name: string; method: ExternalHttpMethod; template: string; access: 'read' | 'write';
    /** Any one accepted scope covers this operation; no scopes means provider enforces its own identity grant. */
    scopes: readonly string[];
    query?: readonly string[];
    /** Extra check on the JSON body. Throws when it is not acceptable. */
    validateBody?(body: unknown): void;
    /** Builds what is sent from what the caller gave, for APIs such as GraphQL. Throws when that is not acceptable. */
    toBody?(body: unknown): unknown;
}
export interface ExternalApiPolicy {
    /** One fixed address, or the site the connection stores in this key field. */
    origin: string | { siteField: string };
    /** Set when the API accepts only one of the provider's methods. */
    authentication?: ExternalAuthenticationType;
    operations: readonly ExternalOperation[];
}
export interface ExternalAnswer { status: number; headers: Record<string, unknown>; body?: string }
/** What one provider allows, and how it differs from the others. */
export interface ProviderExecution {
    /** By API name, which is recorded in the activity log. */
    apis: Readonly<Record<string, ExternalApiPolicy>>;
    /** Sent with every request. */
    headers?: Readonly<Record<string, string>>;
    /** Whether a 2xx answer still reports a failure. */
    isApplicationError?(data: unknown): boolean;
    /** The status an answer stands for, where the provider's own is misleading. 401 means the credential was not accepted, 403 that it may not do this. */
    statusOf?(answer: ExternalAnswer): number;
    /** Why the provider answered 403, if its raw body says so. */
    forbiddenCode?(body: string | undefined): ExternalExecutionErrorCode | undefined;
}
export interface ResolvedExternalRequest { url: URL; api: string; operation: ExternalOperation; body?: string; timeoutMs: number; headers: Record<string, string> }
export interface IExternalExecutionAdapter {
    /** The listed operation with this name, whether or not the caller may use it. */
    find(name: string): { api: string; policy: ExternalApiPolicy; operation: ExternalOperation } | undefined;
    /** The connection supplies its method and site. Without it, only APIs that need neither can be resolved. */
    resolve(request: ExternalExecutionRequest, connection?: Pick<ExternalConnection, 'authenticationType' | 'credentialFields'>): ResolvedExternalRequest;
    allowsScopes(operation: ExternalOperation, grantedScopes: string): boolean;
    isApplicationError(data: unknown): boolean;
    statusOf(answer: ExternalAnswer): number;
    /** Why the provider answered 403, from its raw response body. */
    forbiddenCode(body: string | undefined): ExternalExecutionErrorCode;
}

export interface ExternalAvailableConnection {
    id: number; slug: string; name: string; providerSlug: string; providerCode: string;
    /** The account at the provider, once connected. */
    externalAccountName: string | null;
    status: string; ownershipType: 'personal' | 'shared'; authenticationType: 'oauth2_authorization_code' | 'api_key'; canRead: boolean; canWrite: boolean;
}
/** Narrows the list. A filter never adds a connection the caller may not use. */
export interface ExternalAvailableConnectionFilters {
    id?: number; slug?: string; providerSlug?: string; providerCode?: string; ownershipType?: 'personal' | 'shared';
}
export interface ExternalAvailableConnectionsResponse {
    records: ExternalAvailableConnection[];
    meta: {totalRecords: number; limit: number; offset: number};
}
