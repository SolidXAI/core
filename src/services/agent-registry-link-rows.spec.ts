import { AgentRegistry } from 'src/entities/agent-registry.entity';
import { AgentRole } from 'src/entities/agent-role.entity';
import { RoleMetadata } from 'src/entities/role-metadata.entity';
import { AgentRegistryService } from './agent-registry.service';

// Link rows carry a computed unique key built from the agent and the linked record (for roles,
// "<agent name>:<role name>"), so they must be saved with full records, and a removed link must be
// restored rather than inserted again.
function setup(existing: any[] = []) {
    const agent = { id: 7, name: 'test-agent-3' };
    const roles: Record<number, any> = { 1: { id: 1, name: 'Admin' }, 2: { id: 2, name: 'Internal User' } };
    const saved: any[] = [];
    const recovered: any[] = [];
    const linkRepo = {
        find: jest.fn(async () => existing),
        save: jest.fn(async (row: any) => { saved.push({ ...row }); return row; }),
        create: jest.fn((row: any) => ({ ...row })),
        softRemove: jest.fn(async () => undefined),
        recover: jest.fn(async (row: any) => { recovered.push(row); row.deletedAt = null; }),
    };
    const manager: any = {
        getRepository: (entity: any) => {
            if (entity === AgentRole) return linkRepo;
            if (entity === AgentRegistry) return { findOne: async () => agent };
            if (entity === RoleMetadata) return { findOne: async ({ where }: any) => roles[where.id] ?? null };
            throw new Error('unexpected repository');
        },
    };
    const service = Object.create(AgentRegistryService.prototype);
    const sync = (wanted: number[]) => (service as any).syncLinkRows(manager, 7, AgentRole, 'roleMetadata',
        wanted.map((id) => ({ id, fields: {} })), RoleMetadata);
    return { sync, saved, recovered, linkRepo, agent };
}

describe('AgentRegistryService link rows', () => {
    it('saves new links with the full agent and linked record, so their keys differ', async () => {
        const { sync, saved, agent } = setup();
        await sync([1, 2]);
        expect(saved).toHaveLength(2);
        expect(saved[0].agentRegistry).toBe(agent);
        expect(saved.map((row) => row.roleMetadata.name)).toEqual(['Admin', 'Internal User']);
    });

    it('loads existing links with their agent, so a re-save keeps the key complete', async () => {
        const { sync, linkRepo } = setup();
        await sync([]);
        expect(linkRepo.find).toHaveBeenCalledWith(expect.objectContaining({
            relations: { agentRegistry: true, roleMetadata: true }, withDeleted: true,
        }));
    });

    it('restores a removed link instead of inserting a duplicate', async () => {
        const removed = { id: 40, deletedAt: new Date(), deletedTracker: 'x', roleMetadata: { id: 1 }, agentRegistry: { id: 7 } };
        const { sync, saved, recovered, linkRepo } = setup([removed]);
        await sync([1]);
        expect(recovered).toEqual([removed]);
        expect(linkRepo.create).not.toHaveBeenCalled();
        expect(saved[0]).toEqual(expect.objectContaining({ id: 40, deletedTracker: 'not-deleted' }));
    });
});
