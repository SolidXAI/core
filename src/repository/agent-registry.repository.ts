import { Injectable } from '@nestjs/common';
import { SecurityRuleRepository } from './security-rule.repository';
import { SolidBaseRepository } from './solid-base.repository';
import { RequestContextService } from 'src/services/request-context.service';
import { Brackets, DataSource, DeepPartial, QueryRunner, SelectQueryBuilder } from 'typeorm';
import { InjectDataSource } from '@nestjs/typeorm';
import { AgentRegistry } from '../entities/agent-registry.entity';

@Injectable()
export class AgentRegistryRepository extends SolidBaseRepository<AgentRegistry> {
    constructor(
        @InjectDataSource("default")
        readonly dataSource: DataSource,
        readonly requestContextService: RequestContextService,
        readonly securityRuleRepository: SecurityRuleRepository,
    ) {
        super(AgentRegistry, dataSource, requestContextService, securityRuleRepository);
    }

    /**
     * A proposed agent is private to the user who created it, whatever their role. Every read goes through
     * this query builder, and update/delete/recover load the record first, so they are covered as well.
     * Without an active user (background work) nothing is filtered, as for security rules.
     */
    override async createSecurityRuleAwareQueryBuilder(alias?: string, queryRunner?: QueryRunner): Promise<SelectQueryBuilder<AgentRegistry>> {
        const qb = await super.createSecurityRuleAwareQueryBuilder(alias, queryRunner);
        const activeUser = this.requestContextService?.getActiveUser();
        if (!activeUser) return qb;
        return qb.andWhere(new Brackets((where) => {
            where.where(`${qb.alias}.status <> :proposedAgentStatus`, { proposedAgentStatus: 'proposed' })
                .orWhere(`${qb.alias}.createdBy = :proposedAgentOwnerId`, { proposedAgentOwnerId: activeUser.sub });
        }));
    }

    override merge(entity: AgentRegistry, ...changes: DeepPartial<AgentRegistry>[]): AgentRegistry {
        const merged = super.merge(entity, ...changes);
        // CRUDService saves this entity after merging. Keep its potentially stale version
        // out of that save; version changes use an atomic update query instead.
        delete merged.configVersion;
        return merged;
    }
}
