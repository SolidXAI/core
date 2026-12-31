import {
    BadRequestException,
    ServiceUnavailableException,
    ForbiddenException,
    Injectable,
    Logger,
    NotFoundException,
    UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { CreateApiKeyDto } from 'src/dtos/create-api-key.dto';
import { UpdateApiKeyDto } from 'src/dtos/update-api-key.dto';
import { UserApiKey } from 'src/entities/user-api-key.entity';
import { User } from 'src/entities/user.entity';
import { ActiveUserData } from 'src/interfaces/active-user-data.interface';
import { UserApiKeyRepository } from 'src/repository/user-api-key.repository';
import { PermissionMetadataService } from 'src/services/permission-metadata.service';
import { AuthenticationService } from './authentication.service';
import { EncryptionService } from './encryption.service';
import { apiKeyDeviceKey, isLoginActive } from 'src/helpers/active-login';
import { UserRepository } from 'src/repository/user.repository';

const portalAccessTokenTtl = 300;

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

        const encryptedKey = this.encryption().encrypt(rawKey);
        const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
        if (expiresAt && expiresAt.getTime() <= Date.now()) {
            throw new BadRequestException('API key expiry must be in the future');
        }
        const record = await this.apiKeyRepository.manager.transaction(async (manager) => {
            // Serialize default changes, including simultaneous first-key creation, per user.
            await manager.findOneOrFail(User, { where: { id: userId }, lock: { mode: 'pessimistic_write' } });
            const repo = manager.getRepository(UserApiKey);
            const hasDefault = await repo.exists({ where: { user: { id: userId }, isDefault: true } });
            const isDefault = dto.isDefault ?? !hasDefault;
            if (isDefault) await repo.update({ user: { id: userId }, isDefault: true }, { isDefault: false });
            return repo.save(repo.create({ name: dto.name, hashedKey, encryptedKey, maskedKey,
                isActive: true, isDefault, expiresAt, user }));
        });

        // Never return stored credential material, including the encrypted copy.
        delete (record as any).hashedKey;
        delete (record as any).encryptedKey;
        record.isLegacy = false;

        return { apiKey: rawKey, record };
    }

    /** The one check every use of a raw key goes through: active, unexpired, and owned by an active user. */
    private async requireUsableKey(rawKey: string): Promise<UserApiKey> {
        if (typeof rawKey !== 'string' || !rawKey) throw new UnauthorizedException();
        const keyRecord = await this.apiKeyRepository.findOne({
            where: { hashedKey: this.hash(rawKey), isActive: true },
            relations: ['user', 'user.roles'],
        });

        if (!keyRecord?.user?.active) {
            throw new UnauthorizedException();
        }

        if (keyRecord.expiresAt && keyRecord.expiresAt.getTime() <= Date.now()) {
            throw new UnauthorizedException('API key expired');
        }
        return keyRecord;
    }

    /** Refuse a signed token once its user is deactivated or the API key it came from stops being usable. */
    async requireActiveLogin(userId: number, deviceKey?: string): Promise<void> {
        if (!await isLoginActive(this.apiKeyRepository.manager, userId, deviceKey)) throw new UnauthorizedException();
    }

    async validate(rawKey: string): Promise<ActiveUserData> {
        const keyRecord = await this.requireUsableKey(rawKey);

        // Fire-and-forget — does not need security rule context
        this.apiKeyRepository.update(keyRecord.id, { lastUsedAt: new Date() }).catch((err) => {
            this.logger.warn(`Failed to update lastUsedAt for key ${keyRecord.id}: ${err.message}`);
        });

        const roles = (keyRecord.user.roles ?? []).map((r) => r.name);
        const permissions = await this.permissionMetadataService.findAllUsingRoles(roles);

        return {
            sub: keyRecord.user.id,
            apiKeyId: keyRecord.id,
            username: keyRecord.user.username,
            email: keyRecord.user.email,
            roles,
            permissions: permissions.map((p) => p.name),
        };
    }

    async updateKey(id: number, userId: number, dto: UpdateApiKeyDto): Promise<void> {
        await this.apiKeyRepository.manager.transaction(async (manager) => {
            await manager.findOneOrFail(User, { where: { id: userId }, lock: { mode: 'pessimistic_write' } });
            const repo = manager.getRepository(UserApiKey);
            const key = await repo.createQueryBuilder('key').addSelect('key.encryptedKey')
                .where({ id, user: { id: userId } }).getOne();
            if (!key) throw new NotFoundException('API key not found');
            const isActive = dto.isActive ?? key.isActive;
            if (dto.isDefault === true && (!isActive || !key.encryptedKey
                || (key.expiresAt && key.expiresAt.getTime() <= Date.now()))) {
                throw new BadRequestException('Choose an active, unexpired key generated with encryption enabled');
            }
            if (dto.isDefault === true) {
                await repo.update({ user: { id: userId }, isDefault: true }, { isDefault: false });
            }
            await repo.update(id, { isActive, isDefault: isActive ? (dto.isDefault ?? key.isDefault) : false });
        });
    }

    /** Only the host's token exchange may recover a key; never return it from an API. */
    async getDefaultKey(userId: number): Promise<string> {
        const key = await this.apiKeyRepository.manager.getRepository(UserApiKey)
            .createQueryBuilder('key').addSelect('key.encryptedKey')
            .innerJoinAndSelect('key.user', 'user')
            .where({ user: { id: userId }, isDefault: true, isActive: true }).getOne();
        if (key && (!key.user?.active || key.user.forcePasswordChange)) {
            throw new ForbiddenException('Your account is not eligible for agent sign-in');
        }
        const setupMessage = 'Go to Users → your user → API Keys and generate a new key or nominate an active, unexpired key as default.';
        if (!key || (key.expiresAt && key.expiresAt.getTime() <= Date.now())) {
            throw new ForbiddenException({ message: setupMessage, reason: 'DEFAULT_API_KEY_REQUIRED' });
        }
        if (!key.encryptedKey) {
            throw new ServiceUnavailableException({ message: setupMessage, reason: 'DEFAULT_API_KEY_REQUIRED' });
        }
        const encryption = this.encryption();
        try {
            const rawKey = encryption.decrypt(key.encryptedKey);
            if (this.hash(rawKey) !== key.hashedKey) throw new Error('Key mismatch');
            return rawKey;
        } catch {
            throw new ServiceUnavailableException({ message: setupMessage, reason: 'DEFAULT_API_KEY_REQUIRED' });
        }
    }

    private encryption(): EncryptionService {
        const key = process.env.APP_ENCRYPTION_KEY;
        if (!key) throw new ServiceUnavailableException('APP_ENCRYPTION_KEY is required for API key encryption');
        return new EncryptionService(key);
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
        // The caller may have authenticated another way, so the guard does not vouch for this key.
        const apiKeyRecord = await this.requireUsableKey(apiKey);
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
            apiKeyDeviceKey(apiKeyRecord.id),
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
