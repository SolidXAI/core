import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RequestContextService } from 'src/services/request-context.service';
import { AgentToolCategory } from '../entities/agent-tool-category.entity';
import { SecurityRuleRepository } from './security-rule.repository';
import { SolidBaseRepository } from './solid-base.repository';

@Injectable()
export class AgentToolCategoryRepository extends SolidBaseRepository<AgentToolCategory> {
    constructor(
        @InjectDataSource('default')
        readonly dataSource: DataSource,
        readonly requestContextService: RequestContextService,
        readonly securityRuleRepository: SecurityRuleRepository,
    ) {
        super(AgentToolCategory, dataSource, requestContextService, securityRuleRepository);
    }
}
