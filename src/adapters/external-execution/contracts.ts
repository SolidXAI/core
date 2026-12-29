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
}
export interface ExternalApiPolicy { origin: string; operations: readonly ExternalOperation[] }
/** What one provider allows, and how it differs from the others. */
export interface ProviderExecution {
    /** By API name, which is recorded in the activity log. */
    apis: Readonly<Record<string, ExternalApiPolicy>>;
    /** Sent with every request. */
    headers?: Readonly<Record<string, string>>;
    /** Whether a 2xx answer still reports a failure. */
    isApplicationError?(data: unknown): boolean;
    /** Why the provider answered 403, if its raw body says so. */
    forbiddenCode?(body: string | undefined): ExternalExecutionErrorCode | undefined;
}
export interface ResolvedExternalRequest { url: URL; api: string; operation: ExternalOperation; body?: string; timeoutMs: number; headers: Record<string, string> }
export interface IExternalExecutionAdapter {
    /** The listed operation with this name, whether or not the caller may use it. */
    find(name: string): { api: string; origin: string; operation: ExternalOperation } | undefined;
    resolve(request: ExternalExecutionRequest): ResolvedExternalRequest;
    allowsScopes(operation: ExternalOperation, grantedScopes: string): boolean;
    isApplicationError(data: unknown): boolean;
    /** Why the provider answered 403, from its raw response body. */
    forbiddenCode(body: string | undefined): ExternalExecutionErrorCode;
}

export interface ExternalAvailableConnection {
    id: number; slug: string; name: string; providerSlug: string; providerCode: string;
    status: string; ownershipType: 'personal' | 'shared'; authenticationType: 'oauth2_authorization_code' | 'api_key'; canRead: boolean; canWrite: boolean;
}
export interface ExternalAvailableConnectionsResponse {
    records: ExternalAvailableConnection[];
    meta: {totalRecords: number; limit: number; offset: number};
}
