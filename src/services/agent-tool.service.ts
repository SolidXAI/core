import { Injectable } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ModuleRef  } from "@nestjs/core";
import { EntityManager } from 'typeorm';
import { AgentConfigLinkService } from './agent-config-version.service';
import { AgentSecretService } from './agent-secret.service';
import { AgentTool } from '../entities/agent-tool.entity';
import { AgentToolRepository } from '../repository/agent-tool.repository';

@Injectable()
export class AgentToolService extends AgentConfigLinkService<AgentTool>{
  constructor(
    @InjectEntityManager("default")
    readonly entityManager: EntityManager,
    readonly repo: AgentToolRepository,
    readonly moduleRef: ModuleRef,
    readonly agentSecretService: AgentSecretService,
 ) {
   super(entityManager, repo, 'agentTool', moduleRef, AgentTool);
 }

  /** Also links the secrets the tool's group uses. `linkedSecrets` in the response names the ones that were added. */
  override async create(createDto: any, files: Express.Multer.File[] = [], solidRequestContext: any = {}): Promise<AgentTool & { linkedSecrets: string[] }> {
    const saved = await super.create(createDto, files, solidRequestContext);
    return Object.assign(saved, { linkedSecrets: await this.linkGroupSecrets(saved.id) });
  }

  override async createMany(createDtos: any[], solidRequestContext: any = {}): Promise<(AgentTool & { linkedSecrets: string[] })[]> {
    const saved = await super.createMany(createDtos, solidRequestContext);
    const result: (AgentTool & { linkedSecrets: string[] })[] = [];
    // One by one: tools of the same group share their secrets.
    for (const link of saved) result.push(Object.assign(link, { linkedSecrets: await this.linkGroupSecrets(link.id) }));
    return result;
  }

  private async linkGroupSecrets(agentToolId: number): Promise<string[]> {
    const link = await this.entityManager.getRepository(AgentTool).findOne({
      where: { id: agentToolId },
      relations: { agentRegistry: true, agentToolRegistry: { toolGroup: true } },
    });
    const group = link?.agentToolRegistry?.toolGroup;
    return group && link.agentRegistry ? this.agentSecretService.linkGroupSecrets(link.agentRegistry.id, group) : [];
  }
}
