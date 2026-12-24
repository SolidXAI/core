import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager, In, IsNull } from 'typeorm';
import { AgentToolGroup } from '../entities/agent-tool-group.entity';
import { Secret } from '../entities/secret.entity';
import { asksForTheSame, hasRequiredValues, hasSettings, keepFittingValues, parseConfiguration, secretKeysOf } from '../helpers/agent-tool-group-configuration';
import { AgentToolGroupRepository } from '../repository/agent-tool-group.repository';
import { CRUDService } from './crud.service';

/** Filters of the tool hub that the generic `filters` cannot express. */
type HubFilters = { search?: string; source?: string; category?: string; setup?: string };

const BUILT_IN_TOOL_TYPE = 'solidx';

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

    /**
     * Also accepts the tool hub's filters: `search` (the group or any of its tools), `source` (`curated`: built-in tools only,
     * `team`: the rest, `has-team-tool`), `category` (id) and `setup=configured`. `hubCounts=true` adds the totals of the
     * hub's menu to `meta`; they ignore the filters.
     */
    override async find(query: any, solidRequestContext: any = {}): Promise<any> {
        const { search, source, category, setup, hubCounts, ...basicFilterDto } = query;
        const hubFilters: HubFilters = { search, source, category, setup };
        const isFiltered = Object.values(hubFilters).some(Boolean);
        if (!isFiltered && !hubCounts) return this.findWithoutToolCode(basicFilterDto, solidRequestContext);

        const groups = await this.loadForHub();
        if (isFiltered) {
            const ids = groups.filter((group) => this.matchesHub(group, hubFilters)).map((group) => group.id);
            // No record has id 0: an empty list is not valid SQL.
            const matching = { id: { $in: ids.length ? ids : [0] } };
            basicFilterDto.filters = basicFilterDto.filters ? { $and: [basicFilterDto.filters, matching] } : matching;
        }
        const result = await this.findWithoutToolCode(basicFilterDto, solidRequestContext);
        return hubCounts ? { ...result, meta: { ...result.meta, hubCounts: this.countForHub(groups) } } : result;
    }

    override async findOne(id: number, query: any = {}, solidRequestContext: any = {}) {
        return withoutToolCode(await super.findOne(id, query, solidRequestContext));
    }

    private async findWithoutToolCode(query: any, solidRequestContext: any): Promise<any> {
        const result = await super.find(query, solidRequestContext);
        result?.records?.forEach(withoutToolCode);
        return result;
    }

    /** Every group the user may see, with only what the hub's filters look at. */
    private async loadForHub(): Promise<AgentToolGroup[]> {
        const qb = await this.repo.createSecurityRuleAwareQueryBuilder('toolGroup');
        return qb
            .leftJoin('toolGroup.tools', 'tool')
            .leftJoin('toolGroup.categories', 'category')
            .select(['name', 'title', 'description', 'configurationSchema', 'configured', 'id'].map((field) => `toolGroup.${field}`))
            .addSelect(['tool.id', 'tool.name', 'tool.description', 'tool.type', 'category.id'])
            .getMany();
    }

    private hasTeamTool(group: AgentToolGroup): boolean {
        return group.tools.some((tool) => tool.type !== BUILT_IN_TOOL_TYPE);
    }

    /** The hub lists a group as configured only when it has something to configure. */
    private isSetUp(group: AgentToolGroup): boolean {
        return group.configured === true && hasSettings(group.configurationSchema);
    }

    private matchesHub(group: AgentToolGroup, { search, source, category, setup }: HubFilters): boolean {
        const isCurated = group.tools.length > 0 && !this.hasTeamTool(group);
        if (source === 'curated' && !isCurated) return false;
        if (source === 'team' && isCurated) return false;
        if (source === 'has-team-tool' && !this.hasTeamTool(group)) return false;
        if (category && !group.categories.some((item) => String(item.id) === String(category))) return false;
        if (setup === 'configured' && !this.isSetUp(group)) return false;
        const term = String(search ?? '').trim().toLowerCase();
        const texts = [group.title, group.name, group.description, ...group.tools.flatMap((tool) => [tool.name, tool.description])];
        return !term || texts.some((text) => text?.toLowerCase().includes(term));
    }

    private countForHub(groups: AgentToolGroup[]) {
        const categories: Record<string, number> = {};
        for (const { id } of groups.flatMap((group) => group.categories)) categories[id] = (categories[id] ?? 0) + 1;
        return {
            all: groups.length,
            categories,
            hasTeamTool: groups.filter((group) => this.hasTeamTool(group)).length,
            configured: groups.filter((group) => this.isSetUp(group)).length,
        };
    }

    /** Whether these settings are complete, and every secret they refer to exists and is active. */
    private async isComplete(schema: unknown, values: unknown): Promise<boolean> {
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
     */
    override async update(id: number, dtoAsSent: any, files: Express.Multer.File[] = [], isPartialUpdate: boolean = false, solidRequestContext: any = {}, isUpdate: boolean = false): Promise<AgentToolGroup> {
        const { configured: _ignored, ...updateDto } = dtoAsSent;
        const { configurationSchema: nextSchema, configurationValues: nextValues } = updateDto;
        if (nextSchema !== undefined || nextValues !== undefined) {
            const group = await this.repo.findOne({ where: { id } });
            if (nextValues !== undefined) {
                updateDto.configured = await this.isComplete(nextSchema === undefined ? group?.configurationSchema : nextSchema, nextValues);
            } else {
                if (!hasSettings(nextSchema)) updateDto.configured = true;
                else if (!asksForTheSame(group?.configurationSchema, nextSchema)) updateDto.configured = false;
                const values = parseConfiguration(group?.configurationValues);
                if (values) updateDto.configurationValues = JSON.stringify(keepFittingValues(group.configurationSchema, nextSchema, values));
            }
        }
        return super.update(id, updateDto, files, isPartialUpdate, solidRequestContext, isUpdate);
    }
}
