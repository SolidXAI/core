import { ExternalExecutionErrorCode } from '../../contracts';

/** Google's reasons for a 403: `errors` in the older error format, `details` in the newer one. */
const forbiddenCodes: Record<string, ExternalExecutionErrorCode> = {
    insufficientPermissions: 'INSUFFICIENT_SCOPE', ACCESS_TOKEN_SCOPE_INSUFFICIENT: 'INSUFFICIENT_SCOPE',
    accessNotConfigured: 'PROVIDER_API_DISABLED', SERVICE_DISABLED: 'PROVIDER_API_DISABLED',
    rateLimitExceeded: 'RATE_LIMIT_EXCEEDED', userRateLimitExceeded: 'RATE_LIMIT_EXCEEDED', dailyLimitExceeded: 'RATE_LIMIT_EXCEEDED', RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
};

/** Undefined when Google gives no reason we recognise. */
export function forbiddenCode(body: string | undefined): ExternalExecutionErrorCode | undefined {
    let error: any;
    try { error = JSON.parse(body ?? '')?.error; } catch { return undefined; }
    // Prefer `details`: Gmail reports a missing scope there, next to a vaguer reason in `errors`.
    for (const item of [error?.details, error?.errors].flatMap(list => Array.isArray(list) ? list : [])) {
        const reason = item?.reason;
        if (typeof reason === 'string' && Object.prototype.hasOwnProperty.call(forbiddenCodes, reason)) return forbiddenCodes[reason];
    }
    return undefined;
}
