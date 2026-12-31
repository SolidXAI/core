import { BadRequestException, ConflictException } from '@nestjs/common';
import { ApiKeyDefinition, ApiKeyField, CredentialFields } from './interfaces';

/** The host a secret will be sent to, so only one name directly under the provider's own domain is accepted. */
function site(value: string, suffix: string): string | undefined {
    let url: URL;
    try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : 'https://' + value); } catch { return undefined; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !url.hostname.endsWith(suffix)) return undefined;
    return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(url.hostname.slice(0, -suffix.length)) ? url.hostname : undefined;
}
const checks: Record<Exclude<ApiKeyField['type'], 'site'>, RegExp> = {
    // A colon would move the boundary between user name and secret in Basic authentication.
    email: /^(?=.{1,254}$)[^\s:@\x00-\x1f\x7f]+@[^\s:@\x00-\x1f\x7f]+\.[^\s:@\x00-\x1f\x7f]+$/,
    // Goes into a header between quotes.
    identifier: /^[A-Za-z0-9_-]{1,255}$/,
};
function normalize(field: ApiKeyField, value: unknown): string {
    const text = typeof value === 'string' && value.length <= 2048 ? value.trim() : '';
    const result = field.type === 'site' ? site(text, field.hostSuffix) : checks[field.type].test(text) ? text : undefined;
    if (!result) throw new BadRequestException('Enter a valid ' + field.label);
    return result;
}
/**
 * The values sent along with a key, checked against the definition. Every declared field is required.
 * A field left out keeps its stored value, so a key can be replaced on its own.
 */
export function credentialFields(definition: ApiKeyDefinition, input: unknown, stored?: CredentialFields | null): CredentialFields | null {
    const declared = definition.fields ?? [], values = (input ?? {}) as Record<string, unknown>;
    if (typeof values !== 'object' || Array.isArray(values) || Object.keys(values).some(name => !declared.some(f => f.name === name))) throw new BadRequestException('Invalid or unsupported fields');
    if (!declared.length) return null;
    return Object.fromEntries(declared.map(field => {
        const value = normalize(field, values[field.name] ?? stored?.[field.name]);
        // The account check cannot catch this: one account can have access to several sites.
        if (field.fixed && stored?.[field.name] && value !== stored[field.name]) throw new ConflictException('The ' + field.label + ' cannot be changed; create a new connection');
        return [field.name, value];
    }));
}
/** What stays on a disconnected connection. */
export function fixedCredentialFields(definition: ApiKeyDefinition | undefined, stored?: CredentialFields | null): CredentialFields | null {
    const kept = (definition?.fields ?? []).filter(f => f.fixed && stored?.[f.name]).map(f => [f.name, stored[f.name]]);
    return kept.length ? Object.fromEntries(kept) : null;
}
