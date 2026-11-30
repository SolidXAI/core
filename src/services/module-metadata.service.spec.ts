import { BadRequestException, NotFoundException } from '@nestjs/common';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { ActionMetadata } from '../entities/action-metadata.entity';
import { MenuItemMetadata } from '../entities/menu-item-metadata.entity';
import { ModuleMetadata } from '../entities/module-metadata.entity';
import { Environment } from '../decorators/disallow-in-production.decorator';
import { ModuleMetadataService } from './module-metadata.service';

function makeService(overrides: Record<string, any> = {}) {
  const manager = {
    save: jest.fn(async (_entity, value) => value),
  };
  const moduleMetadataRepo = {
    findOne: jest.fn(),
    preload: jest.fn(async (dto) => ({ ...dto })),
  };
  const dataSource = {
    manager,
    transaction: jest.fn(async (fn) => fn(manager)),
  };
  const moduleMetadataHelperService = {
    getModulePath: jest.fn(async (name: string) => `/tmp/nonexistent-api-${name}`),
    getSolidUiModulePath: jest.fn(async (name: string) => `/tmp/nonexistent-ui-${name}`),
    getModuleMetadataFolderPath: jest.fn(async (name: string) => `/tmp/nonexistent-meta-${name}`),
  };

  const service = new ModuleMetadataService(
    dataSource as any,
    moduleMetadataRepo as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    moduleMetadataHelperService as any,
  );
  Object.assign(service, overrides);
  return { service, manager, moduleMetadataRepo, dataSource, moduleMetadataHelperService };
}

describe('ModuleMetadataService system & deletion protection', () => {
  const originalEnv = process.env.ENV;

  afterEach(() => {
    process.env.ENV = originalEnv;
    jest.restoreAllMocks();
  });

  describe('updateInDB (Point 4)', () => {
    it('rejects changing name or isSystem on an existing system module', async () => {
      const { service, moduleMetadataRepo, manager } = makeService();
      const existing = { id: 1, name: 'solid-core', displayName: 'Solid Core', isSystem: true } as ModuleMetadata;
      moduleMetadataRepo.findOne.mockResolvedValue(existing);

      await expect(service.updateInDB(manager as any, 1, { name: 'renamed-core' } as any)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.updateInDB(manager as any, 1, { isSystem: false } as any)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.updateInDB(manager as any, 1, { isSystem: 'false' } as any)).rejects.toBeInstanceOf(BadRequestException);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('allows display edits on system modules when name and isSystem remain intact', async () => {
      const { service, moduleMetadataRepo, manager } = makeService();
      const existing = { id: 1, name: 'solid-core', displayName: 'Solid Core', isSystem: true } as ModuleMetadata;
      moduleMetadataRepo.findOne.mockResolvedValue(existing);
      moduleMetadataRepo.preload.mockImplementation(async (dto) => ({ ...existing, ...dto }));

      const updated = await service.updateInDB(manager as any, 1, {
        name: 'solid-core',
        displayName: 'Core Platform',
        isSystem: 'true',
      } as any);

      expect(updated.name).toBe('solid-core');
      expect(updated.isSystem).toBe(true);
      expect(updated.displayName).toBe('Core Platform');
      expect(manager.save).toHaveBeenCalledTimes(1);
    });

    it('throws NotFoundException when module id does not exist', async () => {
      const { service, moduleMetadataRepo, manager } = makeService();
      moduleMetadataRepo.findOne.mockResolvedValue(null);

      await expect(service.updateInDB(manager as any, 999, { displayName: 'Missing' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('remove & deleteMany (Point 5)', () => {
    it('disallows deleteMany in production just like remove', () => {
      const { service } = makeService();
      process.env.ENV = Environment.Production;

      expect(() => service.remove(1)).toThrow('ModuleMetadataService.remove');
      expect(() => service.deleteMany([1, 2])).toThrow('ModuleMetadataService.deleteMany');
    });

    it('rejects deleting system modules in single and bulk deletes before touching DB or files', async () => {
      const { service, moduleMetadataRepo, dataSource, moduleMetadataHelperService } = makeService();
      const normal = { id: 2, name: 'orders', isSystem: false } as ModuleMetadata;
      const system = { id: 1, name: 'solid-core', isSystem: true } as ModuleMetadata;

      moduleMetadataRepo.findOne.mockImplementation(async ({ where }: any) => (
        where.id === 1 ? system : where.id === 2 ? normal : null
      ));

      await expect(service.remove(1)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.deleteMany([2, 1])).rejects.toBeInstanceOf(BadRequestException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(moduleMetadataHelperService.getModulePath).not.toHaveBeenCalled();
    });

    it('preserves disk files when DB delete fails and deletes files only after DB commit', async () => {
      const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'module-delete-order-'));
      const apiDir = path.join(tmpRoot, 'solid-api', 'src', 'orders');
      const uiDir = path.join(tmpRoot, 'solid-ui', 'src', 'orders');
      const metaDir = path.join(apiDir, 'metadata');
      await fs.mkdir(metaDir, { recursive: true });
      await fs.mkdir(uiDir, { recursive: true });
      const markerFile = path.join(metaDir, 'orders-metadata.json');
      await fs.writeFile(markerFile, '{}');

      try {
        const mod = { id: 2, name: 'orders', isSystem: false } as ModuleMetadata;
        const menuRepo = {
          find: jest.fn(async () => []),
        };
        const actionRepo = {
          find: jest.fn(async () => []),
          remove: jest.fn(async () => undefined),
        };
        const moduleRepo = {
          remove: jest.fn(),
        };
        const txManager = {
          getRepository: (target: any) => {
            if (target === ModuleMetadata) return moduleRepo;
            if (target === ActionMetadata) return actionRepo;
            if (target === MenuItemMetadata) return menuRepo;
            return undefined;
          },
        };
        const { service, moduleMetadataRepo, dataSource, moduleMetadataHelperService } = makeService();
        moduleMetadataRepo.findOne.mockResolvedValue(mod);
        dataSource.transaction.mockImplementation(async (fn: any) => fn(txManager));
        moduleMetadataHelperService.getModulePath.mockResolvedValue(apiDir);
        moduleMetadataHelperService.getSolidUiModulePath.mockResolvedValue(uiDir);
        moduleMetadataHelperService.getModuleMetadataFolderPath.mockResolvedValue(metaDir);

        // 1. DB rejects module removal (e.g. RESTRICT FK from an AgentRegistry row) -> disk files stay intact.
        moduleRepo.remove.mockRejectedValueOnce(new Error('FK constraint blocks delete'));
        await expect(service.deleteMany([2])).rejects.toThrow('FK constraint blocks delete');
        await expect(fs.access(markerFile)).resolves.toBeUndefined();

        // 2. DB commit succeeds -> disk directories are cleaned up afterward.
        moduleRepo.remove.mockResolvedValueOnce(mod);
        const removed = await service.deleteMany([2]);
        expect(removed).toEqual([mod]);
        await expect(fs.access(apiDir)).rejects.toThrow();
        await expect(fs.access(uiDir)).rejects.toThrow();
      } finally {
        await fs.rm(tmpRoot, { recursive: true, force: true });
      }
    });
  });
});
