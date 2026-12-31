import { BadRequestException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager, In, IsNull } from 'typeorm';
import { AgentTool } from '../entities/agent-tool.entity';
import { AgentToolGroup } from '../entities/agent-tool-group.entity';
import { AgentToolRegistry } from '../entities/agent-tool-registry.entity';
import { Secret } from '../entities/secret.entity';
import { afterSchemaChange, assertConnectionSettings, hasRequiredValues, secretKeysOf, sharedConnectionsOf } from '../helpers/agent-tool-group-configuration';
import { requireSharedConnection } from '../helpers/shared-external-connection';
import { AgentToolGroupRepository } from '../repository/agent-tool-group.repository';
import { AgentToolGroupSubscriber } from '../subscribers/agent-tool-group.subscriber';
import { AgentSecretService } from './agent-secret.service';
import { CRUDService } from './crud.service';

/** Groups whose saved values use one of these secrets need to be set up again: the secret is gone, renamed or switched off. */
export async function markToolGroupsNotConfigured(entityManager: EntityManager, secretKeys: string[]): Promise<void> {
    if (!secretKeys.length) return;
    const groups = await entityManager.getRepository(AgentToolGroup).find({ where: { configured: true } });
    const ids = groups.filter((group) => secretKeysOf(group.configurationSchema, group.configurationValues).some((key) => secretKeys.includes(key)))
        .map((group) => group.id);
    if (ids.length) await entityManager.getRepository(AgentToolGroup).update({ id: In(ids) }, { configured: false });
}

/** Tool code can be large, and a group is loaded to list its tools. Whoever needs the code loads the tool itself. */
function withoutToolCode<T extends Partial<AgentToolGroup>>(group: T): T {
    for (const tool of group?.tools ?? []) delete tool.sourceCode;
    return group;
}

@Injectable()
export class AgentToolGroupService extends CRUDService<AgentToolGroup> implements OnApplicationBootstrap {
    private readonly logger = new Logger(AgentToolGroupService.name);

    constructor(
        @InjectEntityManager('default')
        readonly entityManager: EntityManager,
        readonly repo: AgentToolGroupRepository,
        readonly moduleRef: ModuleRef,
        readonly agentSecretService: AgentSecretService,
    ) {
        super(entityManager, repo, 'agentToolGroup', 'agent-hub', moduleRef);
    }

    /** Sets `configured` on groups saved before that column existed. */
    async onApplicationBootstrap(): Promise<void> {
        try {
            const groups = this.entityManager.getRepository(AgentToolGroup);
            for (const group of await groups.find({ where: { configured: IsNull() } })) {
                await groups.update(group.id, { configured: hasRequiredValues(group.configurationSchema, group.configurationValues) });
            }
        } catch (error: any) {
            this.logger.warn(`Could not set "configured" on existing tool groups: ${error?.message ?? error}`);
        }
    }

    override async find(basicFilterDto: any, solidRequestContext: any = {}): Promise<any> {
        const result = await super.find(basicFilterDto, solidRequestContext);
        result?.records?.forEach(withoutToolCode);
        return result;
    }

    override async findOne(id: number, query: any = {}, solidRequestContext: any = {}) {
        return withoutToolCode(await super.findOne(id, query, solidRequestContext));
    }

    /**
     * Whether these settings are complete: every secret they refer to exists and is active, and the provider of every
     * connection is active. Whether a connection is signed in is left out, or one that expired would unpublish the tools.
     * Throws when a connection is not a shared one of the right provider.
     */
    private async isComplete(schema: unknown, values: unknown): Promise<boolean> {
        assertConnectionSettings(schema);
        let providersActive = true;
        for (const { name, providerCode, slug } of sharedConnectionsOf(schema, values)) {
            const connection = await requireSharedConnection(this.entityManager, slug, providerCode, `Setting ${name}`);
            providersActive &&= connection.provider.isActive;
        }
        if (!providersActive) return false;
        if (!hasRequiredValues(schema, values)) return false;
        const keys = secretKeysOf(schema, values);
        if (!keys.length) return true;
        const secrets = await this.entityManager.getRepository(Secret).find({ where: { key: In(keys), status: 'active' }, select: { key: true } });
        return keys.every((key) => secrets.some((secret) => secret.key === key));
    }

    override async create(createDto: any, files: Express.Multer.File[] = [], solidRequestContext: any = {}): Promise<AgentToolGroup> {
        const configured = await this.isComplete(createDto.configurationSchema, createDto.configurationValues);
        return super.create({ ...createDto, configured }, files, solidRequestContext);
    }

    override async createMany(createDtos: any[], solidRequestContext: any = {}): Promise<AgentToolGroup[]> {
        const dtos = await Promise.all(createDtos.map(async (dto) => ({ ...dto, configured: await this.isComplete(dto.configurationSchema, dto.configurationValues) })));
        return super.createMany(dtos, solidRequestContext);
    }

    /**
     * Changing the schema also removes the saved values that no longer fit it.
     *
     * Keeps `configured` up to date, whatever the caller sent for it: saving values makes it true when they are complete, and
     * asking for other settings makes it false until someone saves the values again.
     *
     * Saving values also links the secrets they refer to, to every agent that has a tool of this group.
     */
    override async update(id: number, dtoAsSent: any, files: Express.Multer.File[] = [], isPartialUpdate: boolean = false, solidRequestContext: any = {}, isUpdate: boolean = false): Promise<AgentToolGroup> {
        const { configured: _ignored, ...updateDto } = dtoAsSent;
        const { configurationSchema: nextSchema, configurationValues: nextValues } = updateDto;
        if (nextSchema !== undefined || nextValues !== undefined) {
            const group = await this.repo.findOne({ where: { id } });
            if (nextValues !== undefined) {
                updateDto.configured = await this.isComplete(nextSchema === undefined ? group?.configurationSchema : nextSchema, nextValues);
            } else {
                assertConnectionSettings(nextSchema);
                Object.assign(updateDto, afterSchemaChange(group, nextSchema));
            }
        }
        const saved = await super.update(id, updateDto, files, isPartialUpdate, solidRequestContext, isUpdate);
        if (nextValues !== undefined) await this.linkSecretsToAgents(id);
        // Changing only the categories does not reach the subscriber, as for the tags of a tool.
        if ('categoriesCommand' in updateDto) {
            await this.moduleRef.get(AgentToolGroupSubscriber, { strict: false }).writeGroupToMetadata(id, this.entityManager);
        }
        return saved;
    }

    /** Built-in tools cannot be deleted, so neither can the group they are in. */
    private async assertNoBuiltInTools(groupIds: number[]): Promise<void> {
        const tool = await this.entityManager.getRepository(AgentToolRegistry).findOne({
            where: { toolGroup: { id: In(groupIds) }, type: 'solidx' }, relations: { toolGroup: true },
        });
        if (tool) throw new BadRequestException(`The tool group "${tool.toolGroup.title}" has built-in tools and cannot be deleted.`);
    }

    override async delete(id: number, solidRequestContext: any = {}): Promise<any> {
        if (id) await this.assertNoBuiltInTools([id]);
        return super.delete(id, solidRequestContext);
    }

    override async deleteMany(ids: number[], solidRequestContext: any = {}): Promise<any> {
        if (ids?.length) await this.assertNoBuiltInTools(ids);
        return super.deleteMany(ids, solidRequestContext);
    }

    private async linkSecretsToAgents(groupId: number): Promise<void> {
        const group = await this.repo.findOne({ where: { id: groupId } });
        const links = await this.entityManager.getRepository(AgentTool).find({
            where: { agentToolRegistry: { toolGroup: { id: groupId } } }, relations: { agentRegistry: true },
        });
        for (const agentId of new Set(links.map((link) => link.agentRegistry.id))) await this.agentSecretService.linkGroupSecrets(agentId, group);
    }
}
