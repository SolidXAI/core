import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
import { AgentToolCategory } from '../entities/agent-tool-category.entity';
import { AgentToolCategoryRepository } from '../repository/agent-tool-category.repository';
import { CRUDService } from './crud.service';

@Injectable()
export class AgentToolCategoryService extends CRUDService<AgentToolCategory> {
    constructor(
        @InjectEntityManager('default')
        readonly entityManager: EntityManager,
        readonly repo: AgentToolCategoryRepository,
        readonly moduleRef: ModuleRef,
    ) {
        super(entityManager, repo, 'agentToolCategory', 'agent-hub', moduleRef);
    }
}
