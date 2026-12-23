import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
import { AgentToolGroup } from '../entities/agent-tool-group.entity';
import { isConfigured, keepFittingValues, parseConfiguration } from '../helpers/agent-tool-group-configuration';
import { AgentToolGroupRepository } from '../repository/agent-tool-group.repository';
import { CRUDService } from './crud.service';

/** Filters of the tool hub that the generic `filters` cannot express. */
type HubFilters = { search?: string; source?: string; category?: string; setup?: string };

const BUILT_IN_TOOL_TYPE = 'solidx';

@Injectable()
export class AgentToolGroupService extends CRUDService<AgentToolGroup> {
    constructor(
        @InjectEntityManager('default')
        readonly entityManager: EntityManager,
        readonly repo: AgentToolGroupRepository,
        readonly moduleRef: ModuleRef,
    ) {
        super(entityManager, repo, 'agentToolGroup', 'agent-hub', moduleRef);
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
        if (!isFiltered && !hubCounts) return super.find(basicFilterDto, solidRequestContext);

        const groups = await this.loadForHub();
        if (isFiltered) {
            const ids = groups.filter((group) => this.matchesHub(group, hubFilters)).map((group) => group.id);
            // No record has id 0: an empty list is not valid SQL.
            const matching = { id: { $in: ids.length ? ids : [0] } };
            basicFilterDto.filters = basicFilterDto.filters ? { $and: [basicFilterDto.filters, matching] } : matching;
        }
        const result = await super.find(basicFilterDto, solidRequestContext);
        return hubCounts ? { ...result, meta: { ...result.meta, hubCounts: this.countForHub(groups) } } : result;
    }

    /** Every group the user may see, with only what the hub's filters look at. */
    private async loadForHub(): Promise<AgentToolGroup[]> {
        const qb = await this.repo.createSecurityRuleAwareQueryBuilder('toolGroup');
        return qb
            .leftJoin('toolGroup.tools', 'tool')
            .leftJoin('toolGroup.categories', 'category')
            .select(['name', 'title', 'description', 'configurationSchema', 'configurationValues', 'id'].map((field) => `toolGroup.${field}`))
            .addSelect(['tool.id', 'tool.name', 'tool.description', 'tool.type', 'category.id'])
            .getMany();
    }

    private hasTeamTool(group: AgentToolGroup): boolean {
        return group.tools.some((tool) => tool.type !== BUILT_IN_TOOL_TYPE);
    }

    private matchesHub(group: AgentToolGroup, { search, source, category, setup }: HubFilters): boolean {
        const isCurated = group.tools.length > 0 && !this.hasTeamTool(group);
        if (source === 'curated' && !isCurated) return false;
        if (source === 'team' && isCurated) return false;
        if (source === 'has-team-tool' && !this.hasTeamTool(group)) return false;
        if (category && !group.categories.some((item) => String(item.id) === String(category))) return false;
        if (setup === 'configured' && !isConfigured(group.configurationSchema, group.configurationValues)) return false;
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
            configured: groups.filter((group) => isConfigured(group.configurationSchema, group.configurationValues)).length,
        };
    }

    /** Changing the schema also removes the saved values that no longer fit it. */
    override async update(id: number, updateDto: any, files: Express.Multer.File[] = [], isPartialUpdate: boolean = false, solidRequestContext: any = {}, isUpdate: boolean = false): Promise<AgentToolGroup> {
        if (updateDto.configurationSchema !== undefined && updateDto.configurationValues === undefined) {
            const group = await this.repo.findOne({ where: { id } });
            const values = parseConfiguration(group?.configurationValues);
            if (values) {
                const fitting = keepFittingValues(group.configurationSchema, updateDto.configurationSchema, values);
                updateDto = { ...updateDto, configurationValues: JSON.stringify(fitting) };
            }
        }
        return super.update(id, updateDto, files, isPartialUpdate, solidRequestContext, isUpdate);
    }
}
