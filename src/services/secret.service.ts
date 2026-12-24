import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ModuleRef } from "@nestjs/core";
import { EntityManager, In } from 'typeorm';
import { CRUDService } from 'src/services/crud.service';
import { Secret } from '../entities/secret.entity';
import { SecretRepository } from '../repository/secret.repository';
import { EncryptionService } from './encryption.service';
import { AgentSecret } from '../entities/agent-secret.entity';
import { agentIdsForCatalog, markActiveAgentsDraft } from './agent-config-version.service';
import { markToolGroupsNotConfigured } from './agent-tool-group.service';

const MASKED_SECRET_VALUE = "********";

@Injectable()
export class SecretService extends CRUDService<Secret> {
  private readonly logger = new Logger(SecretService.name);
  private readonly encryptionService: EncryptionService | null;

  constructor(
    @InjectEntityManager("default")
    readonly entityManager: EntityManager,
    readonly repo: SecretRepository,
    readonly moduleRef: ModuleRef,
  ) {
    super(entityManager, repo, 'secret', 'solid-core', moduleRef);
    const encKey = process.env.APP_ENCRYPTION_KEY;
    this.encryptionService = encKey ? new EncryptionService(encKey) : null;
    if (!encKey) {
      this.logger.warn('APP_ENCRYPTION_KEY is not set — secrets cannot be encrypted or decrypted');
    }
  }

  async create(createDto: any, files: Express.Multer.File[] = [], solidRequestContext: any = {}): Promise<Secret> {
    const preparedDto = this.prepareSecretForSave(createDto, true);
    const saved = await super.create(preparedDto, files, solidRequestContext);
    return this.maskSecret(saved);
  }

  async update(
    id: number,
    updateDto: any,
    files: Express.Multer.File[] = [],
    isPartialUpdate = false,
    solidRequestContext: any = {},
    isUpdate = false,
  ): Promise<Secret> {
    const preparedDto = this.prepareSecretForSave(updateDto, false);
    const [keyBefore] = await this.activeKeys([id]);
    const saved = await super.update(id, preparedDto, files, isPartialUpdate, solidRequestContext, isUpdate);
    await markActiveAgentsDraft(this.entityManager, await agentIdsForCatalog(this.entityManager, AgentSecret, 'secret', [id]));
    const [keyAfter] = await this.activeKeys([id]);
    if (keyBefore && keyBefore !== keyAfter) await markToolGroupsNotConfigured(this.entityManager, [keyBefore]);
    return this.maskSecret(saved);
  }

  override async delete(id: number, solidRequestContext: any = {}) {
    const agentIds = await agentIdsForCatalog(this.entityManager, AgentSecret, 'secret', [id]);
    const keys = await this.activeKeys([id]);
    const result = await super.delete(id, solidRequestContext);
    await markActiveAgentsDraft(this.entityManager, agentIds);
    await markToolGroupsNotConfigured(this.entityManager, keys);
    return result;
  }

  override async deleteMany(ids: number[], solidRequestContext: any = {}) {
    const agentIds = await agentIdsForCatalog(this.entityManager, AgentSecret, 'secret', ids);
    const keys = await this.activeKeys(ids);
    const result = await super.deleteMany(ids, solidRequestContext);
    await markActiveAgentsDraft(this.entityManager, agentIds);
    await markToolGroupsNotConfigured(this.entityManager, keys);
    return result;
  }

  async createMany(createDtos: any[], solidRequestContext: any = {}): Promise<Secret[]> {
    const preparedDtos = createDtos.map((dto) => this.prepareSecretForSave(dto, true));
    const saved = await super.createMany(preparedDtos, solidRequestContext);
    return saved.map((secret) => this.maskSecret(secret));
  }

  async find(basicFilterDto: any, solidRequestContext: any = {}): Promise<any> {
    const response = await super.find(basicFilterDto, solidRequestContext);
    return {
      ...response,
      records: (response.records ?? []).map((secret: Secret) => this.maskSecret(secret)),
    };
  }

  async findOne(id: number, query: any = {}, solidRequestContext: any = {}) {
    const secret = await super.findOne(id, query, solidRequestContext);
    return this.maskSecret(secret);
  }

  async getSecretsContext(): Promise<Record<string, any>> {
    const secrets = await this.repo.find({
      where: { status: "active" } as any,
    });

    const context: Record<string, any> = {};
    for (const secret of secrets) {
      try {
        this.assignSecretPath(context, secret.key, this.decryptAndCoerce(secret));
        secret.lastAccessedAt = new Date();
      } catch (error) {
        this.logger.warn(`Failed to resolve secret "${secret.key}": ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (secrets.length > 0) {
      await this.repo.save(secrets);
    }

    return context;
  }

  /**
   * Resolves one secret to its decrypted, type-coerced value.
   *
   * `key` is the literal key column value — "smtp.password" is one row, not a path.
   * Callers must resolve at point of use and must not cache the result.
   */
  async resolve(key: string): Promise<any> {
    const resolved = await this.resolveMany([key]);
    return resolved[key];
  }

  /**
   * Resolves whatever of `keys` exists and is active, in a single query, omitting the
   * rest. Returns a flat map keyed by the literal keys requested.
   *
   * For callers that can report a missing key better than this service can — the test
   * runner lets an unresolved key surface at the step that references it, which names
   * the token and locates the failure. Prefer resolveMany elsewhere.
   *
   * Still fail-closed on infrastructure: an absent APP_ENCRYPTION_KEY or a failed
   * decrypt throws rather than yielding a partial map.
   */
  async resolveAvailable(keys: string[]): Promise<Record<string, any>> {
    const uniqueKeys = Array.from(new Set((keys ?? []).filter(Boolean)));
    if (uniqueKeys.length === 0) {
      return {};
    }

    const secrets = await this.repo.find({
      where: { key: In(uniqueKeys), status: "active" } as any,
    });

    const resolved = secrets.reduce((resolved, secret) => {
      resolved[secret.key] = this.decryptAndCoerce(secret);
      return resolved;
    }, {} as Record<string, any>);

    await this.markAccessed(secrets.map((secret) => secret.id));
    return resolved;
  }

  /** Sets `lastAccessedAt` on the given secret rows. A failure is logged, not thrown: the resolution already succeeded. */
  private async markAccessed(ids: number[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    try {
      await this.repo.update({ id: In(ids) } as any, { lastAccessedAt: new Date() } as any);
    } catch (error) {
      this.logger.warn(`Failed to update lastAccessedAt for secrets: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async findAvailableKeys(keys: string[]): Promise<string[]> {
    const uniqueKeys = Array.from(new Set((keys ?? []).filter(Boolean)));
    if (uniqueKeys.length === 0) return [];
    const secrets = await this.repo.find({
      where: { key: In(uniqueKeys), status: "active" } as any,
      select: { key: true } as any,
    });
    return secrets.map((secret) => secret.key);
  }

  /**
   * Resolves several secrets in a single query, returning a flat map keyed by the
   * literal keys requested.
   *
   * Fail-closed: throws for a key that is missing, inactive or undecryptable rather
   * than omitting it from the result. A credential that silently resolves to undefined
   * becomes an empty password on an outbound request.
   */
  async resolveMany(keys: string[]): Promise<Record<string, any>> {
    const resolved = await this.resolveAvailable(keys);

    const missing = Array.from(new Set((keys ?? []).filter(Boolean))).filter(
      (key) => !(key in resolved),
    );
    if (missing.length > 0) {
      throw new NotFoundException(`No active secret found for: ${missing.join(', ')}`);
    }

    return resolved;
  }

  private async activeKeys(ids: number[]): Promise<string[]> {
    const secrets = await this.repo.find({ where: { id: In(ids ?? []), status: 'active' } as any, select: { key: true } as any });
    return secrets.map((secret) => secret.key);
  }

  private prepareSecretForSave(dto: any, requireValue: boolean): any {
    const preparedDto = { ...dto };
    const rawValue = preparedDto.value;
    const hasNewValue = rawValue !== undefined && rawValue !== null && rawValue !== MASKED_SECRET_VALUE;

    if (requireValue && !hasNewValue) {
      throw new BadRequestException('Secret value is required.');
    }

    if (hasNewValue) {
      preparedDto.value = this.encrypt(String(rawValue));
      preparedDto.lastRotatedAt = new Date();
    } else {
      delete preparedDto.value;
    }

    return preparedDto;
  }

  private encrypt(value: string): string {
    if (!this.encryptionService) {
      throw new BadRequestException('APP_ENCRYPTION_KEY must be set before secrets can be saved.');
    }

    return this.encryptionService.isEncrypted(value) ? value : this.encryptionService.encrypt(value);
  }

  private decryptAndCoerce(secret: Secret): any {
    if (!this.encryptionService) {
      throw new BadRequestException('APP_ENCRYPTION_KEY must be set before secrets can be used.');
    }

    const decryptedValue = this.encryptionService.decrypt(secret.value);
    switch (secret.valueType) {
      case 'json':
        return JSON.parse(decryptedValue);
      case 'number':
        return Number(decryptedValue);
      case 'boolean':
        return decryptedValue === 'true' || decryptedValue === '1';
      case 'string':
      default:
        return decryptedValue;
    }
  }

  private assignSecretPath(target: Record<string, any>, key: string, value: any): void {
    const parts = String(key)
      .split('.')
      .map((part) => part.trim())
      .filter(Boolean);

    if (parts.length === 0) {
      return;
    }

    let cursor = target;
    parts.slice(0, -1).forEach((part) => {
      cursor[part] = cursor[part] && typeof cursor[part] === 'object' ? cursor[part] : {};
      cursor = cursor[part];
    });
    cursor[parts[parts.length - 1]] = value;
  }

  private maskSecret(secret: Secret): Secret {
    if (secret) {
      secret.value = MASKED_SECRET_VALUE;
    }
    return secret;
  }
}
