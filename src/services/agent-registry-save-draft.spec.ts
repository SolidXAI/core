import { AgentRegistryService } from './agent-registry.service';

describe('saving the whole agent draft in one transaction', () => {
    afterEach(() => jest.restoreAllMocks());

    function setup() {
        const txManager: any = { queryRunner: { id: 'tx' }, getRepository: jest.fn() };
        const outerRepo: any = { manager: { id: 'outer' }, marker: 'agent repository' };
        const service: any = Object.create(AgentRegistryService.prototype);
        Object.assign(service, {
            repo: outerRepo,
            entityManager: { transaction: jest.fn(async (callback: any) => callback(txManager)) },
        });
        return { service, txManager, outerRepo };
    }

    it('runs the agent save and the links on the transaction, then returns the saved agent', async () => {
        const { service, txManager, outerRepo } = setup();
        const seen: any[] = [];
        jest.spyOn(AgentRegistryService.prototype, 'update').mockImplementation(async function (this: any, id: number) {
            seen.push({ manager: this.entityManager, repoManager: this.repo.manager, marker: this.repo.marker });
            return { id } as any;
        });
        const apply = jest.spyOn(AgentRegistryService.prototype as any, 'applyLinks').mockResolvedValue(undefined);
        txManager.getRepository.mockReturnValue({ findOne: async () => ({ id: 9, name: 'saved' }) });

        const result = await service.saveDraft(9, { agent: { title: 'New' }, links: { roles: [2] } }, {});

        expect(seen).toEqual([{ manager: txManager, repoManager: txManager, marker: 'agent repository' }]);
        expect(apply).toHaveBeenCalledWith(txManager, 9, expect.objectContaining({ roles: [{ id: 2, fields: {} }] }));
        expect(result).toEqual({ id: 9, name: 'saved' });
        // The service itself is untouched: only the bound copy uses the transaction.
        expect(service.repo).toBe(outerRepo);
        expect(outerRepo.manager).toEqual({ id: 'outer' });
    });

    it('fails the whole save when a link step fails, so the transaction rolls back', async () => {
        const { service, txManager } = setup();
        txManager.getRepository.mockReturnValue({ findOne: async () => ({ id: 9, status: 'draft' }) });
        jest.spyOn(AgentRegistryService.prototype, 'update').mockResolvedValue({ id: 9 } as any);
        jest.spyOn(AgentRegistryService.prototype as any, 'applyLinks').mockRejectedValue(new Error('Linked record 4 no longer exists.'));
        await expect(service.saveDraft(9, { agent: {}, links: {} }, {})).rejects.toThrow('Linked record 4 no longer exists.');
    });

    it('rejects bad links before writing anything', async () => {
        const { service } = setup();
        const update = jest.spyOn(AgentRegistryService.prototype, 'update');
        await expect(service.saveDraft(9, { agent: {}, links: { secrets: [{ id: 1, envVarName: 'DATABASE_URL' }] } }, {}))
            .rejects.toThrow(/environment variable name/);
        await expect(service.saveDraft(9, { agent: {}, links: { tools: [{ id: 3 }, { id: 3 }] } }, {}))
            .rejects.toThrow(/more than once/);
        expect(update).not.toHaveBeenCalled();
        expect(service.entityManager.transaction).not.toHaveBeenCalled();
    });

    it('creates the agent when there is no id', async () => {
        const { service, txManager } = setup();
        const create = jest.spyOn(AgentRegistryService.prototype, 'create').mockResolvedValue({ id: 12 } as any);
        jest.spyOn(AgentRegistryService.prototype as any, 'applyLinks').mockResolvedValue(undefined);
        txManager.getRepository.mockReturnValue({ findOne: async () => ({ id: 12 }) });
        await service.saveDraft(null, { agent: { name: 'new-agent', status: 'active', publishedVersionId: 4 } }, {});
        expect(create).toHaveBeenCalledWith({ name: 'new-agent', status: 'draft' }, [], {});
    });

    it('never changes the status of an existing agent, so saving a live agent keeps it live', async () => {
        const { service, txManager } = setup();
        const update = jest.spyOn(AgentRegistryService.prototype, 'update').mockResolvedValue({ id: 9 } as any);
        jest.spyOn(AgentRegistryService.prototype as any, 'applyLinks').mockResolvedValue(undefined);
        txManager.getRepository.mockReturnValue({ findOne: async () => ({ id: 9, status: 'active' }) });
        await service.saveDraft(9, { agent: { title: 'Edited', status: 'draft', configVersion: 7 } }, {});
        // The stored status is sent back unchanged: the generic save requires the field.
        expect(update).toHaveBeenCalledWith(9, { title: 'Edited', status: 'active' }, [], false, {});
    });
});
