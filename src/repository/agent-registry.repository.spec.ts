import { DataSource } from 'typeorm';
import { AgentRegistryRepository } from './agent-registry.repository';
import { SolidBaseRepository } from './solid-base.repository';

describe('AgentRegistryRepository proposed agent access', () => {
    function build(activeUser: any) {
        const conditions: any[] = [];
        const where: any = {
            where: (sql: string, params: any) => { conditions.push([sql, params]); return where; },
            orWhere: (sql: string, params: any) => { conditions.push([sql, params]); return where; },
        };
        const qb: any = { alias: 'entity', andWhere: jest.fn((brackets: any) => { brackets.whereFactory(where); return qb; }) };
        jest.spyOn(SolidBaseRepository.prototype, 'createSecurityRuleAwareQueryBuilder').mockResolvedValue(qb);
        const repository = new AgentRegistryRepository(
            { createEntityManager: () => ({}) } as unknown as DataSource,
            { getActiveUser: () => activeUser } as any,
            {} as any,
        );
        return { repository, qb, conditions };
    }
    afterEach(() => jest.restoreAllMocks());

    it.each([[['Internal User']], [['Admin']]])('limits proposed agents to their creator for %s', async (roles) => {
        const { repository, conditions } = build({ sub: 3, roles });
        await repository.createSecurityRuleAwareQueryBuilder('entity');
        expect(conditions).toEqual([
            ['entity.status <> :proposedAgentStatus', { proposedAgentStatus: 'proposed' }],
            ['entity.createdBy = :proposedAgentOwnerId', { proposedAgentOwnerId: 3 }],
        ]);
    });

    it('does not filter without an active user', async () => {
        const { repository, qb } = build(undefined);
        await repository.createSecurityRuleAwareQueryBuilder('entity');
        expect(qb.andWhere).not.toHaveBeenCalled();
    });
});
