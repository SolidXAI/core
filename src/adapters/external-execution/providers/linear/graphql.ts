import { BadRequestException } from '@nestjs/common';
import { ExternalAnswer, ExternalOperation } from '../../contracts';
import { op } from '../operation';

type Check = (value: unknown) => boolean;
export const id: Check = v => typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v);
export const ids: Check = v => Array.isArray(v) && v.length <= 100 && v.every(id);
export const text: Check = v => typeof v === 'string' && v.length <= 65536;
export const filled: Check = v => text(v) && !!(v as string).trim();
export const whole = (min: number, max: number): Check => v => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
export const date: Check = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v));
export const orNull = (check: Check): Check => v => v === null || check(v);
const object: Check = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** Every list is paged: pass `pageInfo.endCursor` as `after` while `hasNextPage` is true. */
export const page: Record<string, Check> = { first: whole(1, 100), after: filled };
/** Linear's own filter object. It can only narrow a list, and Linear checks its contents. */
export const filtered: Record<string, Check> = { ...page, filter: object };
export const pageInfo = 'pageInfo { hasNextPage endCursor }';

/**
 * One fixed GraphQL document. Callers send only the listed values as the request body, never a query of their own.
 * `variables` arranges those values when the document expects them in another shape.
 */
export function gql(name: string, access: 'read' | 'write', scopes: string[], document: string, inputs: Record<string, Check> = {}, required: string[] = [],
    variables: (input: any) => Record<string, unknown> = input => input): ExternalOperation {
    return { ...op(name, 'POST', '/graphql', access, scopes), toBody(body: unknown = {}) {
        const input = body as Record<string, unknown>;
        if (!object(body) || Object.keys(input).some(k => !Object.prototype.hasOwnProperty.call(inputs, k) || !inputs[k](input[k])) || required.some(k => !Object.prototype.hasOwnProperty.call(input, k)))
            throw new BadRequestException('Invalid Linear request body');
        return { query: document, variables: variables(input) };
    } };
}

const statuses: Record<string, number> = { AUTHENTICATION_ERROR: 401, FORBIDDEN: 403, RATELIMITED: 429 };
/** GraphQL can report a failure with any status, so go by Linear's own code. A missing scope must not look like a rejected credential. */
export function statusOf({ status, body }: ExternalAnswer): number {
    if (!body?.includes('"errors"')) return status;
    let error: any;
    try { error = JSON.parse(body)?.errors?.[0]; } catch { return status; }
    const known = statuses[String(error?.extensions?.code).toUpperCase()] ?? status;
    return known === 401 && /\bscope\b/i.test(String(error?.message)) ? 403 : known;
}
export const isApplicationError = (data: unknown) => Array.isArray((data as any)?.errors) && (data as any).errors.length > 0;
