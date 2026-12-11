import {
    ForbiddenException,
    Injectable,
    Logger,
    NotFoundException,
    UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { LessThan } from 'typeorm';
import { ERROR_MESSAGES } from 'src/constants/error-messages';
import { CreateApiKeyDto } from 'src/dtos/create-api-key.dto';
import { UpdateApiKeyDto } from 'src/dtos/update-api-key.dto';
import { UserApiKey } from 'src/entities/user-api-key.entity';
import { User } from 'src/entities/user.entity';
import { ActiveUserData } from 'src/interfaces/active-user-data.interface';
import { UserApiKeyRepository } from 'src/repository/user-api-key.repository';
import { PermissionMetadataService } from 'src/services/permission-metadata.service';
import { AuthenticationService } from './authentication.service';
import { UserRepository } from 'src/repository/user.repository';

const portalAccessTokenTtl = 300;

/** Name given to keys minted for AgentHub chat sign-in, so they can be found and cleaned up. */
export const AGENT_CHAT_KEY_NAME = 'AgentHub chat (automatic)';

/** Lifetime of a chat key. The AgentHub worker keeps using the key for the whole chat. */
export function agentChatKeyTtlHours(): number {
    const hours = Number(process.env.AGENT_HUB_CHAT_KEY_TTL_HOURS);
    return Number.isFinite(hours) && hours > 0 ? Math.min(hours, 72) : 12;
}

@Injectable()
export class ApiKeyService {
    private readonly logger = new Logger(ApiKeyService.name);

    constructor(
        private readonly apiKeyRepository: UserApiKeyRepository,
        private readonly permissionMetadataService: PermissionMetadataService,
        private readonly authenticationService: AuthenticationService,
        private readonly userRepository: UserRepository,
    ) { }

    async generate(userId: number, dto: CreateApiKeyDto): Promise<{ apiKey: string; record: UserApiKey }> {
        const user = await this.apiKeyRepository.manager.findOne(User, {
            where: { id: userId },
            select: ['id', 'isAllowedToGenerateApiKeys'],
        });

        if (!user?.isAllowedToGenerateApiKeys) {
            throw new ForbiddenException('You are not allowed to generate API keys');
        }

        const rawKey = 'sldx_' + randomBytes(32).toString('hex');
        const hashedKey = this.hash(rawKey);
        const maskedKey = 'sldx_****' + rawKey.slice(-4);

        const record = this.apiKeyRepository.create({
            name: dto.name,
            hashedKey,
            maskedKey,
            isActive: true,
            expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
            user,
        });

        await this.apiKeyRepository.save(record);

        // Strip hashedKey from the returned record — maskedKey is all the UI needs
        delete (record as any).hashedKey;

        return { apiKey: rawKey, record };
    }

    /**
     * Mints a short-lived personal key for AgentHub chat sign-in, so a signed-in
     * user never has to paste a key. The key acts as the user, like any personal
     * key, but expires after a few hours (AGENT_HUB_CHAT_KEY_TTL_HOURS, default 12).
     *
     * It does not require isAllowedToGenerateApiKeys: that flag gates permanent
     * keys, and this key can do nothing the caller's own signed-in session
     * cannot already do, for less time. The controller only allows it from a
     * signed-in session, never from another key, so a key cannot renew itself.
     *
     * Each call also deletes this user's expired chat keys.
     */
    async generateAgentChatKey(userId: number): Promise<{ apiKey: string; expiresAt: Date }> {
        const user = await this.apiKeyRepository.manager.findOne(User, {
            where: { id: userId },
            select: ['id', 'active'],
        });
        if (!user || user.active === false) {
            throw new ForbiddenException('This user cannot sign in to AgentHub chat');
        }

        const expired = await this.apiKeyRepository.find({
            select: ['id'],
            where: { user: { id: userId }, name: AGENT_CHAT_KEY_NAME, expiresAt: LessThan(new Date()) },
        });
        if (expired.length > 0) {
            await this.apiKeyRepository.delete(expired.map((key) => key.id));
        }

        const rawKey = 'sldx_' + randomBytes(32).toString('hex');
        const expiresAt = new Date(Date.now() + agentChatKeyTtlHours() * 3600 * 1000);
        await this.apiKeyRepository.save(this.apiKeyRepository.create({
            name: AGENT_CHAT_KEY_NAME,
            hashedKey: this.hash(rawKey),
            maskedKey: 'sldx_****' + rawKey.slice(-4),
            isActive: true,
            expiresAt,
            user,
        }));
        return { apiKey: rawKey, expiresAt };
    }

    async validate(rawKey: string): Promise<ActiveUserData> {
        const hashedKey = this.hash(rawKey);

        // Bypass security rules for auth validation — must find the key regardless of caller context
        const keyRecord = await this.apiKeyRepository.findOne({
            where: { hashedKey, isActive: true },
            relations: ['user', 'user.roles'],
        });

        if (!keyRecord) {
            throw new UnauthorizedException();
        }

        if (keyRecord.expiresAt && keyRecord.expiresAt < new Date()) {
            throw new UnauthorizedException('API key expired');
        }

        // Fire-and-forget — does not need security rule context
        this.apiKeyRepository.update(keyRecord.id, { lastUsedAt: new Date() }).catch((err) => {
            this.logger.warn(`Failed to update lastUsedAt for key ${keyRecord.id}: ${err.message}`);
        });

        const roles = (keyRecord.user.roles ?? []).map((r) => r.name);
        const permissions = await this.permissionMetadataService.findAllUsingRoles(roles);

        return {
            sub: keyRecord.user.id,
            username: keyRecord.user.username,
            email: keyRecord.user.email,
            roles,
            permissions: permissions.map((p) => p.name),
            apiKeyId: keyRecord.id,
        };
    }

    async updateKey(id: number, userId: number, dto: UpdateApiKeyDto): Promise<void> {
        const keyRecord = await this.apiKeyRepository.findOne({
            where: { id, user: { id: userId } },
        });

        if (!keyRecord) {
            throw new NotFoundException('API key not found');
        }

        await this.apiKeyRepository.manager
            .createQueryBuilder()
            .update(UserApiKey)
            .set({ isActive: dto.isActive })
            .where('id = :id', { id })
            .execute();
    }

    async createPortalSession(rawKey: string) {
        if (typeof rawKey !== 'string' || !rawKey) {
            throw new UnauthorizedException();
        }
        const key = this.requirePortalKey(await this.apiKeyRepository.findOne({
            where: { hashedKey: this.hash(rawKey), isActive: true },
            relations: ['user', 'user.roles'],
        }));
        const user = key.user;
        const remainingSeconds = key.expiresAt
            ? Math.floor((key.expiresAt.getTime() - Date.now()) / 1000)
            : portalAccessTokenTtl;
        const expiresIn = Math.min(remainingSeconds, portalAccessTokenTtl);
        if (expiresIn <= 0) {
            throw new UnauthorizedException();
        }
        const accessToken = await this.authenticationService.generatePortalAccessToken(user, key.id, expiresIn);
        this.apiKeyRepository.update(key.id, { lastUsedAt: new Date() }).catch((err) => {
            this.logger.warn(`Failed to update lastUsedAt for key ${key.id}: ${err.message}`);
        });
        return {
            accessToken,
            user: {
                id: user.id,
                email: user.email,
                mobile: user.mobile,
                username: user.username,
                roles: user.roles.map((role) => role.name),
            },
        };
    }

    async validatePortalSession(keyId: number, userId: number): Promise<ActiveUserData> {
        if (!Number.isSafeInteger(keyId) || keyId <= 0 || !Number.isSafeInteger(userId) || userId <= 0) {
            throw new UnauthorizedException();
        }
        const key = this.requirePortalKey(await this.apiKeyRepository.findOne({
            where: { id: keyId, isActive: true, user: { id: userId } },
            relations: ['user', 'user.roles'],
        }));
        const roles = key.user.roles.map((role) => role.name);
        const permissions = await this.permissionMetadataService.findAllUsingRoles(roles);
        return {
            sub: key.user.id,
            username: key.user.username,
            email: key.user.email,
            roles,
            permissions: permissions.map((permission) => permission.name),
            portalApiKeyId: keyId,
        };
    }

    private requirePortalKey(key: UserApiKey | null): UserApiKey {
        if (!key?.isActive || !key.user?.active || key.user.forcePasswordChange
            || (key.expiresAt && key.expiresAt.getTime() <= Date.now())) {
            throw new UnauthorizedException();
        }
        return key;
    }

    async apiKeyMe(apiKey: string) {

        const hasedKey = this.hash(apiKey);
        const apiKeyRecord = await this.apiKeyRepository.findOne({
            where: {
                hashedKey: hasedKey,
            },
            relations: {
                user: {
                    roles: true
                }
            }
        });

        if (!apiKeyRecord) {
            throw new UnauthorizedException(ERROR_MESSAGES.INVALID_CREDENTIALS);
        }

        const user = apiKeyRecord.user;

        // Keyed on the API key record so every call for this key reuses one
        // refresh-token bucket. Without it each call mints a fresh key and
        // therefore a new bucket with a refreshTokenTtl lifetime - a client
        // polling this endpoint would accumulate them without bound.
        //
        // The consequence is that replicas sharing one API key share one
        // bucket and invalidate each other, which is exactly the behaviour
        // before per-device sessions existed, and is benign here: an API key
        // is a permanent credential, so a failed refresh just re-mints.
        const tokens = await this.authenticationService.generateTokens(
            user,
            `apikey-${apiKeyRecord.id}`,
        );


        return {
            user: {
                email: user.email,
                mobile: user.mobile,
                username: user.username,
                forcePasswordChange: user.forcePasswordChange,
                id: user.id,
                roles: user.roles.map((role) => role.name)
            },
            ...tokens
        }
    }

    private hash(rawKey: string): string {
        return createHash('sha256').update(rawKey).digest('hex');
    }
}
