import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ActiveUserData } from '../interfaces/active-user-data.interface';
import { ExternalConnection } from '../entities/external-connection.entity';
import { ExternalConnectionProvider } from '../entities/external-connection-provider.entity';
import { PermissionMetadata } from '../entities/permission-metadata.entity';
import { User } from '../entities/user.entity';

export const externalPermissionPrefix = 'external-connection:';
export const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function externalSlug(name: string, supplied?: unknown): string {
    const slug = supplied === undefined ? name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80).replace(/-$/, '') : supplied;
    if (typeof slug !== 'string' || slug.length > 80 || !slugPattern.test(slug)) throw new BadRequestException('Use a unique lowercase slug (letters, numbers and hyphens)');
    return slug;
}
export const providerActions = ['manage', 'use'] as const;
export const connectionActions = ['manage', 'consume:read', 'consume:write', 'activity:view'] as const;
export const staticExternalPermissions = [
    ...providerActions.map(a => externalPermissionPrefix + 'provider:*:' + a),
    ...connectionActions.map(a => externalPermissionPrefix + 'connection:*:' + a),
    'external-connection:personal:consume:read', 'external-connection:personal:consume:write',
    'external-connection:shared:create',
];
export function hasExternalPermission(user: ActiveUserData, resource: 'provider' | 'connection', slug: string, action: string) {
    if (!slug || !slugPattern.test(slug)) return false;
    return !!user?.permissions?.some(p => p === externalPermissionPrefix + resource + ':' + slug + ':' + action ||
        p === externalPermissionPrefix + resource + ':*:' + action);
}
export function hasCapability(user: ActiveUserData, permission: string) {
    return !!user?.permissions?.includes(externalPermissionPrefix + permission);
}
export function requireCapability(user: ActiveUserData, permission: string) {
    if (!hasCapability(user, permission)) throw new ForbiddenException('External connection permission required');
}
export function providerAllowed(user: ActiveUserData, p: ExternalConnectionProvider, action: 'manage' | 'use') {
    return hasExternalPermission(user, 'provider', p.slug, action);
}
export function connectionAllowed(user: ActiveUserData, c: ExternalConnection, action: typeof connectionActions[number]) {
    if (c.ownershipType === 'personal') {
        if (c.userId !== user?.sub) return false;
        return action === 'manage' || action === 'activity:view' || hasCapability(user, 'personal:' + action);
    }
    return hasExternalPermission(user, 'connection', c.slug, action);
}
export function resourceSlugs(user: ActiveUserData, resource: 'provider' | 'connection', actions: readonly string[]): string[] | null {
    const names = user?.permissions ?? [];
    if (actions.some(a => names.includes(externalPermissionPrefix + resource + ':*:' + a))) return null;
    return [...new Set(names.flatMap(p => {
        const match = /^external-connection:(provider|connection):([a-z0-9-]+):(.+)$/.exec(p);
        return match && match[1] === resource && slugPattern.test(match[2]) && actions.includes(match[3]) ? [match[2]] : [];
    }))];
}
export async function registerExternalPermissions(m: EntityManager, resource: 'provider' | 'connection', slug: string) {
    const actions = resource === 'provider' ? providerActions : connectionActions;
    const repo = m.getRepository(PermissionMetadata);
    for (const action of actions) {
        const name = externalPermissionPrefix + resource + ':' + slug + ':' + action;
        // A previously issued slug must never silently inherit old grants.
        if (await repo.existsBy({ name })) throw new ForbiddenException('External resource slug has already been reserved');
        await repo.save(repo.create({ name }));
    }
}
/** Read actual role memberships and permission mappings, not a JWT snapshot or permission cache. */
export async function currentExternalActor(m: EntityManager, userId: number): Promise<ActiveUserData> {
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new UnauthorizedException();
    const user = await m.findOne(User, { where: { id: userId }, relations: ['roles', 'roles.permissions'] });
    if (!user?.active || user.forcePasswordChange) throw new UnauthorizedException();
    return { sub: user.id, username: user.username, email: user.email, roles: (user.roles ?? []).map(r => r.name),
        permissions: [...new Set((user.roles ?? []).flatMap(r => (r.permissions ?? []).map(p => p.name)))] };
}
