import 'reflect-metadata';
import { createHash } from 'crypto';
import { instanceToPlain } from 'class-transformer';
import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { UserApiKey } from '../entities/user-api-key.entity';
import { ApiKeyService } from './api-key.service';
import { EncryptionService } from './encryption.service';

describe('recoverable default API keys', () => {
    const originalKey = process.env.APP_ENCRYPTION_KEY;
    beforeEach(() => { process.env.APP_ENCRYPTION_KEY = 'api-key-test-encryption'; });
    afterAll(() => {
        if (originalKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
        else process.env.APP_ENCRYPTION_KEY = originalKey;
    });

    function setup() {
        let selected: any = null;
        const rows: any[] = [];
        const qb: any = {};
        for (const method of ['addSelect', 'innerJoinAndSelect', 'where']) qb[method] = jest.fn().mockReturnValue(qb);
        qb.getOne = jest.fn(async () => selected);
        const repo = {
            createQueryBuilder: jest.fn(() => qb),
            exists: jest.fn(async () => rows.some(row => row.isDefault)),
            create: jest.fn(data => Object.assign(new UserApiKey(), data)),
            save: jest.fn(async record => { record.id = rows.length + 1; rows.push({ ...record }); return record; }),
            update: jest.fn(async (where, values) => {
                for (const row of rows) {
                    if (typeof where === 'number' ? row.id === where : row.isDefault && row.user.id === where.user.id) Object.assign(row, values);
                }
            }),
        };
        const user = { id: 5, active: true, isAllowedToGenerateApiKeys: true, roles: [] };
        const manager: any = {
            findOne: jest.fn(async () => user), findOneOrFail: jest.fn(async () => user),
            getRepository: jest.fn(() => repo), transaction: jest.fn(async run => run(manager)),
        };
        const service = new ApiKeyService({ manager, findOne: qb.getOne, update: repo.update } as any,
            { findAllUsingRoles: async () => [] } as any, {} as any, undefined);
        return { service, repo, manager, rows, user, qb, select: (row: any) => { selected = row; } };
    }

    it('stores an authenticated encrypted copy and hash, returning only the one-time raw key', async () => {
        const { service, rows, manager, repo } = setup();
        const first = await service.generate(5, { name: 'First' });
        const stored = rows[0];
        expect(new EncryptionService(process.env.APP_ENCRYPTION_KEY!).decrypt(stored.encryptedKey)).toBe(first.apiKey);
        expect(stored.hashedKey).toBe(createHash('sha256').update(first.apiKey).digest('hex'));
        expect(stored.isDefault).toBe(true);
        expect(first.record.isLegacy).toBe(false);
        expect(first.record).not.toHaveProperty('encryptedKey');
        expect(first.record).not.toHaveProperty('hashedKey');
        expect(manager.findOneOrFail).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
        await service.generate(5, { name: 'Second' });
        expect(rows.map(row => row.isDefault)).toEqual([true, false]);
        await service.generate(5, { name: 'Replacement', isDefault: true });
        expect(rows.map(row => row.isDefault)).toEqual([false, false, true]);
        expect(repo.update).toHaveBeenCalledWith({ user: { id: 5 }, isDefault: true }, { isDefault: false });
    });

    it('fails generation without encryption configuration and leaves hash-only validation working', async () => {
        const { service, select, user, rows } = setup();
        delete process.env.APP_ENCRYPTION_KEY;
        await expect(service.generate(5, { name: 'No encryption' })).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(rows).toHaveLength(0);
        select({ id: 1, user, isActive: true, expiresAt: null });
        await expect(service.validate('legacy-key')).resolves.toMatchObject({ sub: 5 });
    });

    it('returns only the current user’s selected default after decrypting and verifying its hash', async () => {
        const { service, rows, select, user, qb } = setup();
        const generated = await service.generate(5, { name: 'Default' });
        select({ ...rows[0], user });
        await expect(service.getDefaultKey(5)).resolves.toBe(generated.apiKey);
        expect(qb.where).toHaveBeenCalledWith({ user: { id: 5 }, isDefault: true, isActive: true });
        expect(qb.addSelect).toHaveBeenCalledWith('key.encryptedKey');
        select({ ...rows[0], user, hashedKey: 'tampered' });
        await expect(service.getDefaultKey(5)).rejects.toBeInstanceOf(ServiceUnavailableException);
        select({ ...rows[0], user });
        process.env.APP_ENCRYPTION_KEY = 'wrong-key';
        await expect(service.getDefaultKey(5)).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('rejects missing, expired, inactive-user and legacy defaults without returning credentials', async () => {
        const { service, select, user } = setup();
        for (const row of [null, { user, expiresAt: new Date(0) }, { user: { ...user, active: false } }]) {
            select(row);
            await expect(service.getDefaultKey(5)).rejects.toBeInstanceOf(ForbiddenException);
        }
        select({ user, encryptedKey: null });
        await expect(service.getDefaultKey(5)).rejects.toBeInstanceOf(ServiceUnavailableException);
        const plain = instanceToPlain(Object.assign(new UserApiKey(), { name: 'Secret', encryptedKey: 'enc:secret', hashedKey: 'hash', isDefault: true }));
        expect(plain).toMatchObject({ name: 'Secret', isDefault: true });
        expect(plain).not.toHaveProperty('encryptedKey');
        expect(plain).not.toHaveProperty('hashedKey');
    });

    it('marks default-key setup failures separately from account and server configuration errors', async () => {
        const { service, select, user, rows } = setup();
        const expectSetupError = async () => {
            try { await service.getDefaultKey(5); throw new Error('Expected rejection'); }
            catch (error) { expect(error.getResponse()).toMatchObject({ reason: 'DEFAULT_API_KEY_REQUIRED' }); }
        };
        for (const record of [null, { user, expiresAt: new Date(0) }, { user, encryptedKey: null }]) {
            select(record);
            await expectSetupError();
        }
        await service.generate(5, { name: 'Encrypted' });
        select({ ...rows[0], user, encryptedKey: 'corrupted' });
        await expectSetupError();
        select({ ...rows[0], user: { ...user, active: false } });
        await service.getDefaultKey(5).catch(error => expect(error.getResponse()).not.toHaveProperty('reason'));
        select({ ...rows[0], user });
        delete process.env.APP_ENCRYPTION_KEY;
        await service.getDefaultKey(5).catch(error => expect(error.getResponse()).not.toHaveProperty('reason'));
    });

    it('switches the default, clears it on revocation and scopes nomination to the owner', async () => {
        const { service, rows, select, qb } = setup();
        await service.generate(5, { name: 'First' });
        await service.generate(5, { name: 'Second' });
        select(rows[1]);
        await service.updateKey(2, 5, { isDefault: true });
        expect(rows.map(row => row.isDefault)).toEqual([false, true]);
        expect(qb.where).toHaveBeenCalledWith({ id: 2, user: { id: 5 } });
        await service.updateKey(2, 5, { isActive: false });
        expect(rows[1]).toMatchObject({ isActive: false, isDefault: false });
        await expect(service.updateKey(2, 5, { isDefault: true })).rejects.toThrow('active, unexpired');
        select(null);
        await expect(service.updateKey(2, 99, { isDefault: true })).rejects.toThrow('API key not found');
        select({ ...rows[0], encryptedKey: null });
        await expect(service.updateKey(1, 5, { isDefault: true })).rejects.toThrow('active, unexpired');
    });
});
