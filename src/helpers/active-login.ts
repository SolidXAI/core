import { EntityManager } from 'typeorm';
import { User } from '../entities/user.entity';
import { UserApiKey } from '../entities/user-api-key.entity';

/** Names the login created by exchanging an API key, so that it can end with the key. */
export const apiKeyDeviceKey = (keyId: number) => `apikey-${keyId}`;

/**
 * Whether a signed token may still be used. A token stays valid until it expires, so check the
 * account, and for a login that came from an API key the key itself, against the database.
 * Uses the manager directly: security rules must not hide the account being authenticated.
 */
export async function isLoginActive(m: EntityManager, userId: number, deviceKey?: string): Promise<boolean> {
    if (!Number.isSafeInteger(userId) || userId <= 0) return false;
    if (!await m.getRepository(User).existsBy({ id: userId, active: true })) return false;
    const keyId = /^apikey-(\d+)$/.exec(deviceKey ?? '')?.[1];
    if (!keyId) return true;
    const key = await m.getRepository(UserApiKey).findOne({
        where: { id: Number(keyId), isActive: true, user: { id: userId } }, select: { id: true, expiresAt: true },
    });
    return !!key && (!key.expiresAt || key.expiresAt.getTime() > Date.now());
}
