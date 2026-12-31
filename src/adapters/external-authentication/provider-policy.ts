import { BadRequestException } from '@nestjs/common';
import { ExternalConnectionProvider } from '../../entities/external-connection-provider.entity';
import { ProviderDefinition } from './interfaces';
import { API_KEY, ExternalAuthenticationType, OAUTH } from './authentication-types';
import { definition as google } from './providers/google/definition';
import { definition as microsoft } from './providers/microsoft/definition';
import { definition as facebook } from './providers/facebook/definition';
import { definition as linkedin } from './providers/linkedin/definition';
import { definition as x } from './providers/x/definition';
import { definition as github } from './providers/github/definition';
import { definition as slack } from './providers/slack/definition';
import { definition as atlassian } from './providers/atlassian/definition';
import { definition as trello } from './providers/trello/definition';
import { definition as linear } from './providers/linear/definition';

export const providerDefinitions = { google, microsoft, facebook, linkedin, x, github, slack, atlassian, trello, linear };
export type BuiltInProvider = Exclude<keyof typeof providerDefinitions, 'google'>;
export const builtInPolicies = Object.fromEntries(Object.entries(providerDefinitions).filter(([code]) => code !== 'google').map(([code, p]) => [code, { auth: p.authorizationUrl, token: p.tokenUrl, profile: p.profileUrl, base: p.baseUrl, scopes: p.requiredScopes, pkce: p.pkce, refresh: p.refresh }])) as Record<BuiltInProvider, { auth: string; token: string; profile: string; base: string; scopes: string[]; pkce: boolean; refresh: ProviderDefinition['refresh'] }>;
export function providerPolicy(code: string): ProviderDefinition | undefined {
    return Object.prototype.hasOwnProperty.call(providerDefinitions, code) ? providerDefinitions[code as keyof typeof providerDefinitions] : undefined;
}
/** Providers offer API keys only when their definition says how to send and verify one. */
export function supportedAuthenticationTypes(code: string): ExternalAuthenticationType[] { return providerPolicy(code)?.apiKey ? [OAUTH, API_KEY] : [OAUTH]; }
export function requiresRefresh(code: string) { return (providerPolicy(code)?.refresh ?? 'required') === 'required'; }
export function validateProviderPolicy(p: Pick<ExternalConnectionProvider, 'code' | 'authorizationUrl' | 'tokenUrl' | 'profileUrl' | 'baseUrl' | 'revocationUrl' | 'scopes'>) {
    const policy = providerPolicy(p.code);
    if (!(policy?.requiredScopes ?? ['openid']).every(scope => (p.scopes ?? '').split(/\s+/).includes(scope))) throw new BadRequestException('Required provider scopes are missing');
    // Preserve existing Google configurations, whose endpoints are already checked by the shared allowlist.
    if (!policy || policy.configuration?.endpointMode === 'editable') return;
    let validAuth = p.authorizationUrl === policy.authorizationUrl && p.tokenUrl === policy.tokenUrl;
    if (policy.configuration?.endpointMode === 'tenant') {
        const defaultTenant = policy.configuration.tenantDefault;
        let tenant: string;
        try { tenant = new URL(p.authorizationUrl).pathname.split('/')[1]; } catch { throw new BadRequestException('Invalid tenant authorization URL'); }
        const validTenant = /^(common|organizations|consumers|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/.test(tenant);
        validAuth = validTenant && p.authorizationUrl === policy.authorizationUrl.replace('/' + defaultTenant + '/', '/' + tenant + '/') &&
            p.tokenUrl === policy.tokenUrl.replace('/' + defaultTenant + '/', '/' + tenant + '/');
    }
    if (!validAuth || p.profileUrl !== policy.profileUrl || p.baseUrl !== policy.baseUrl ||
        (p.revocationUrl && p.revocationUrl !== policy.revocationUrl)) throw new BadRequestException('Invalid endpoints for this built-in provider');
}
