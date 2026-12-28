import { Injectable, Logger } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ModuleRef  } from "@nestjs/core";
import { EntityManager, In } from 'typeorm';
import { AgentConfigLinkService } from './agent-config-version.service';
import { AgentSecret } from '../entities/agent-secret.entity';
import { AgentToolGroup } from '../entities/agent-tool-group.entity';
import { Secret } from '../entities/secret.entity';
import { secretKeysOf } from '../helpers/agent-tool-group-configuration';
import { AgentSecretRepository } from '../repository/agent-secret.repository';

@Injectable()
export class AgentSecretService extends AgentConfigLinkService<AgentSecret>{
  private readonly logger = new Logger(AgentSecretService.name);

  constructor(
    @InjectEntityManager("default")
    readonly entityManager: EntityManager,
    readonly repo: AgentSecretRepository,
    readonly moduleRef: ModuleRef,
      
 ) {
   super(entityManager, repo, 'agentSecret', moduleRef, AgentSecret);
 }

  /**
   * Links the secrets chosen in the settings of a tool group to an agent, and returns the keys it added. Skips the ones the
   * agent already has, and missing or inactive ones, because an agent cannot start with those.
   */
  async linkGroupSecrets(agentId: number, group: Pick<AgentToolGroup, 'configurationSchema' | 'configurationValues'>): Promise<string[]> {
    const added: string[] = [];
    try {
      const keys = secretKeysOf(group.configurationSchema, group.configurationValues);
      if (!keys.length) return added;

      const secrets = await this.entityManager.getRepository(Secret).find({
        where: { key: In(keys), status: 'active' }, select: { id: true, key: true }, order: { id: 'ASC' },
      });
      const linked = await this.entityManager.getRepository(AgentSecret).find({
        where: { agentRegistry: { id: agentId } }, relations: { secret: true },
      });
      const usedNames = new Set(linked.map((link) => link.envVarName));
      for (const secret of secrets.filter(({ id }) => !linked.some((link) => link.secret?.id === id))) {
        const envVarName = freeEnvVarName(secret.key, usedNames);
        await this.create({ agentRegistryId: agentId, secretId: secret.id, envVarName });
        usedNames.add(envVarName);
        added.push(secret.key);
      }
    } catch (error: any) {
      // What the caller saved stays saved. The agent's page shows which secrets are still missing.
      this.logger.warn(`Could not link every secret of a tool group to agent ${agentId}: ${error?.message ?? error}`);
    }
    return added;
  }
}

/** A valid environment variable name for a secret key, e.g. "jira-token" becomes "jira_token", that the agent does not use yet. */
function freeEnvVarName(secretKey: string, usedNames: Set<string>): string {
  const base = secretKey.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(?=\d)/, '_');
  let name = base;
  for (let count = 2; usedNames.has(name); count += 1) name = `${base}_${count}`;
  return name;
}
