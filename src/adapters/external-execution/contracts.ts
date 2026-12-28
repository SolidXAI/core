export type ExternalHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
export type ExternalQueryValue = string | number | boolean;
export interface ExternalExecutionRequest {
    connectionId: number;
    api: string;
    method: ExternalHttpMethod;
    path: string;
    query?: Record<string, ExternalQueryValue | ExternalQueryValue[]>;
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
    correlationId?: string;
}
export type ExternalExecutionErrorCode = 'CONNECTION_NOT_FOUND' | 'PERMISSION_DENIED' | 'PROVIDER_DISABLED' |
    'CONNECTION_NOT_READY' | 'REAUTHORIZATION_REQUIRED' | 'INSUFFICIENT_SCOPE' |
    'DESTINATION_NOT_ALLOWED' | 'OPERATION_NOT_ALLOWED' | 'RATE_LIMIT_EXCEEDED' |
    'REQUEST_TIMEOUT' | 'RESPONSE_TOO_LARGE' | 'PROVIDER_ERROR' | 'EXECUTION_OUTCOME_UNKNOWN';
export interface ExternalExecutionResponse<T = unknown> {
    executionId: string; connectionId: number; providerCode: string; api: string;
    ok: boolean; status: number | null; durationMs: number; headers: Record<string, string>;
    data?: T; error?: { code: ExternalExecutionErrorCode; message: string; retryable: boolean; retryAfterMs?: number };
}
export interface ExternalOperation {
    name: string; method: ExternalHttpMethod; template: string; access: 'read' | 'write';
    /** Any one accepted scope covers this operation; no scopes means provider enforces its own identity grant. */
    scopes: readonly string[];
    query?: readonly string[];
}
export interface ResolvedExternalRequest { url: URL; operation: ExternalOperation; body?: string; timeoutMs: number; headers: Record<string, string> }
export interface IExternalExecutionAdapter {
    resolve(request: ExternalExecutionRequest): ResolvedExternalRequest;
    allowsScopes(operation: ExternalOperation, grantedScopes: string): boolean;
    isApplicationError(data: unknown): boolean;
}

export interface ExternalAvailableConnection {
    id: number; slug: string; name: string; providerSlug: string; providerCode: string;
    status: string; ownershipType: 'personal' | 'shared'; canRead: boolean; canWrite: boolean;
}
export interface ExternalAvailableConnectionsResponse {
    records: ExternalAvailableConnection[];
    meta: {totalRecords: number; limit: number; offset: number};
}
