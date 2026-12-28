import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RequestContextService } from 'src/services/request-context.service';
import { AgentToolGroup } from '../entities/agent-tool-group.entity';
import { SecurityRuleRepository } from './security-rule.repository';
import { SolidBaseRepository } from './solid-base.repository';

@Injectable()
export class AgentToolGroupRepository extends SolidBaseRepository<AgentToolGroup> {
    constructor(
        @InjectDataSource('default')
        readonly dataSource: DataSource,
        readonly requestContextService: RequestContextService,
        readonly securityRuleRepository: SecurityRuleRepository,
    ) {
        super(AgentToolGroup, dataSource, requestContextService, securityRuleRepository);
    }
}
