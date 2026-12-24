import { AgentToolGroupService, markToolGroupsNotConfigured } from './agent-tool-group.service';
import { asksForTheSame, hasRequiredValues, secretKeysOf, keepFittingValues } from '../helpers/agent-tool-group-configuration';
import { CRUDService } from './crud.service';

const schema = [
    { name: 'baseUrl', type: 'shortText' },
    { name: 'token', type: 'secret' },
    { name: 'region', type: 'selectionStatic', selectionStaticValues: ['eu:Europe', 'us:United States'] },
];
const values = { baseUrl: 'https://acme.test', token: '$ACME_TOKEN', region: 'eu' };

describe('AgentToolGroupService.update', () => {
    let superUpdate: jest.SpyInstance;
    beforeEach(() => {
        superUpdate = jest.spyOn(CRUDService.prototype, 'update').mockImplementation(async (id: number, dto: any) => ({ id, ...dto }));
    });
    afterEach(() => superUpdate.mockRestore());

    async function sentValues(updateDto: any, saved: any = { configurationSchema: JSON.stringify(schema), configurationValues: JSON.stringify(values) }) {
        const service: AgentToolGroupService = Object.create(AgentToolGroupService.prototype);
        Object.assign(service, { repo: { findOne: jest.fn(async () => saved) } });
        await service.update(5, updateDto, [], true);
        const sent = superUpdate.mock.calls[0][1].configurationValues;
        return typeof sent === 'string' ? JSON.parse(sent) : sent;
    }
    const withSchema = (next: any) => ({ configurationSchema: JSON.stringify(next) });

    it('keeps every value when settings are added, reordered or relabelled', async () => {
        const next = [{ name: 'pageSize', type: 'int' }, ...[...schema].reverse().map((setting) => ({ ...setting, displayName: 'New label' }))];
        expect(await sentValues(withSchema(next))).toEqual(values);
    });

    it('drops only the values of removed, renamed and retyped settings', async () => {
        expect(await sentValues(withSchema([{ name: 'url', type: 'shortText' }, { name: 'token', type: 'shortText' }, schema[2]]))).toEqual({ region: 'eu' });
    });

    it('drops a chosen option that is no longer offered', async () => {
        const next = [schema[0], schema[1], { ...schema[2], selectionStaticValues: ['us:United States'] }];
        expect(await sentValues(withSchema(next))).toEqual({ baseUrl: values.baseUrl, token: values.token });
    });

    it('drops all values when the schema is cleared', async () => {
        expect(await sentValues({ configurationSchema: null })).toEqual({});
    });

    it('reads columns that were saved as parsed JSON', async () => {
        expect(await sentValues(withSchema([schema[0]]), { configurationSchema: schema, configurationValues: values })).toEqual({ baseUrl: values.baseUrl });
    });

    it('leaves the values alone when the schema is not part of the update, new values are sent, or nothing is saved', async () => {
        expect(await sentValues({ title: 'Acme' })).toBeUndefined();
        superUpdate.mockClear();
        expect(await sentValues({ ...withSchema([]), configurationValues: '{"a":1}' })).toEqual({ a: 1 });
        superUpdate.mockClear();
        expect(await sentValues(withSchema([]), { configurationSchema: null, configurationValues: null })).toBeUndefined();
    });
});

describe('AgentToolGroupService configured flag', () => {
    const required = [{ name: 'token', displayName: 'Token', type: 'secret', required: true }, { name: 'note', type: 'shortText' }];
    const saved = { id: 5, configurationSchema: JSON.stringify(required), configurationValues: '{"token":"$SLACK"}', configured: true };
    let spies: jest.SpyInstance[];
    beforeEach(() => {
        spies = [
            jest.spyOn(CRUDService.prototype, 'update').mockImplementation(async (_id: number, dto: any) => dto),
            jest.spyOn(CRUDService.prototype, 'create').mockImplementation(async (dto: any) => dto),
            jest.spyOn(CRUDService.prototype, 'createMany').mockImplementation(async (dtos: any[]) => dtos),
        ];
    });
    afterEach(() => spies.forEach((spy) => spy.mockRestore()));

    function serviceWith(activeSecrets: string[] = ['SLACK']) {
        const service: AgentToolGroupService = Object.create(AgentToolGroupService.prototype);
        const secrets = { find: async () => activeSecrets.map((key) => ({ key })) };
        Object.assign(service, { repo: { findOne: async () => saved }, entityManager: { getRepository: () => secrets } });
        return service;
    }
    const update = async (dto: any, secrets?: string[]): Promise<any> => serviceWith(secrets).update(5, dto, [], true);

    it('is true once complete values are saved, and false when one is missing', async () => {
        expect((await update({ configurationValues: '{"token":"$SLACK"}' })).configured).toBe(true);
        expect((await update({ configurationValues: '{"note":"x"}' })).configured).toBe(false);
    });

    it('is false when a chosen secret does not exist or is not active', async () => {
        expect((await update({ configurationValues: '{"token":"$SLACK"}' }, [])).configured).toBe(false);
    });

    it('becomes false when the schema asks for something else, even if no value is missing', async () => {
        expect((await update({ configurationSchema: JSON.stringify([...required, { name: 'channel', type: 'shortText' }]) })).configured).toBe(false);
    });

    it('stays as it is when only labels or the order change, or the configuration is not part of the update', async () => {
        const relabelled = [required[1], { ...required[0], displayName: 'Bot token' }];
        expect(await update({ configurationSchema: JSON.stringify(relabelled) })).not.toHaveProperty('configured');
        expect(await update({ title: 'Slack' })).toEqual({ title: 'Slack' });
    });

    it('is true when no settings are left', async () => {
        expect((await update({ configurationSchema: '[]' })).configured).toBe(true);
    });

    it('cannot be set by the caller', async () => {
        expect(await update({ title: 'Slack', configured: true })).toEqual({ title: 'Slack' });
        expect(await serviceWith().create({ configurationSchema: required, configured: true })).toMatchObject({ configured: false });
    });

    it('is worked out for new groups', async () => {
        expect(await serviceWith().create({ name: 'plain' })).toMatchObject({ configured: true });
        expect(await serviceWith().createMany([{ configurationSchema: required }, {}])).toMatchObject([{ configured: false }, { configured: true }]);
    });

    it('is filled in on start for groups that never had it', async () => {
        const groups = { find: async () => [{ ...saved, id: 1 }, { ...saved, id: 2, configurationValues: null }], update: jest.fn() };
        const service = serviceWith();
        Object.assign(service, { entityManager: { getRepository: () => groups } });
        await service.onApplicationBootstrap();
        expect(groups.update.mock.calls).toEqual([[1, { configured: true }], [2, { configured: false }]]);
    });

    it('becomes false for the groups that use a secret that is gone', async () => {
        const groups = { find: async () => [saved, { ...saved, id: 6, configurationValues: '{"token":"$OTHER"}' }], update: jest.fn() };
        await markToolGroupsNotConfigured({ getRepository: () => groups } as any, ['SLACK']);
        expect(groups.update).toHaveBeenCalledTimes(1);
        expect(groups.update.mock.calls[0][0].id.value).toEqual([5]);
        expect(groups.update.mock.calls[0][1]).toEqual({ configured: false });
    });
});

describe('AgentToolGroupService.find', () => {
    const required = [{ name: 'token', type: 'secret', required: true }];
    const groups = [
        { id: 1, name: 'jira', title: 'Jira', configurationSchema: JSON.stringify(required), configured: true, categories: [{ id: 7 }, { id: 8 }], tools: [{ name: 'search_issues', type: 'custom' }] },
        { id: 2, name: 'browser', title: 'Browser', configured: true, categories: [{ id: 8 }], tools: [{ name: 'browser_open', type: 'solidx' }] },
        { id: 3, name: 'mixed', title: 'Mixed', configurationSchema: required, configured: false, categories: [], tools: [{ name: 'a', type: 'solidx' }, { name: 'b', description: 'Sends MAIL', type: 'custom' }] },
        { id: 4, name: 'empty', title: 'Empty', categories: [], tools: [] },
    ];
    let superFind: jest.SpyInstance;
    let loads: number;
    beforeEach(() => {
        loads = 0;
        superFind = jest.spyOn(CRUDService.prototype, 'find').mockImplementation(async (dto: any) => ({ meta: { totalRecords: 9 }, records: [], dto }));
    });
    afterEach(() => superFind.mockRestore());

    async function find(query: any) {
        const service: AgentToolGroupService = Object.create(AgentToolGroupService.prototype);
        const qb: any = { getMany: async () => { loads += 1; return groups; } };
        for (const method of ['leftJoin', 'select', 'addSelect']) qb[method] = () => qb;
        Object.assign(service, { repo: { createSecurityRuleAwareQueryBuilder: async () => qb } });
        return service.find(query);
    }
    const idsFor = async (query: any) => (await find(query)).dto.filters.id.$in;

    it('leaves a normal query as it is', async () => {
        const filters = { name: { $eq: 'jira' } };
        expect((await find({ limit: 10, filters })).dto).toEqual({ limit: 10, filters });
        expect(loads).toBe(0);
    });

    it.each([
        [{ search: ' JIRA ' }, [1]], [{ search: 'browser_open' }, [2]], [{ search: 'mail' }, [3]], [{ search: 'nothing' }, [0]],
        [{ source: 'curated' }, [2]], [{ source: 'team' }, [1, 3, 4]], [{ source: 'has-team-tool' }, [1, 3]],
        [{ category: '8' }, [1, 2]], [{ setup: 'configured' }, [1]], [{ category: '8', source: 'team' }, [1]],
    ])('finds the groups for %j', async (query, ids) => {
        expect(await idsFor(query)).toEqual(ids);
    });

    it('keeps paging and other filters', async () => {
        const { dto } = await find({ offset: 12, limit: 12, filters: { name: { $eq: 'x' } }, search: 'jira' });
        expect(dto).toEqual({ offset: 12, limit: 12, filters: { $and: [{ name: { $eq: 'x' } }, { id: { $in: [1] } }] } });
    });

    it('counts all groups, whatever the filters are', async () => {
        const { meta } = await find({ search: 'jira', hubCounts: 'true' });
        expect(meta).toEqual({ totalRecords: 9, hubCounts: { all: 4, categories: { 7: 1, 8: 2 }, hasTeamTool: 2, configured: 1 } });
    });
});

describe('keepFittingValues', () => {
    it('drops the old value when the schema now fixes it', () => {
        const open = { name: 'version', type: 'shortText' };
        const fixed = { ...open, readonly: true, defaultValue: 'v2' };
        expect(keepFittingValues([open], [fixed], { version: 'v1' })).toEqual({});
        expect(keepFittingValues([fixed], [{ ...fixed, defaultValue: 'v3' }], { version: 'v2' })).toEqual({});
        expect(keepFittingValues([fixed], [fixed], { version: 'v1' })).toEqual({ version: 'v1' });
        expect(keepFittingValues([open], [{ ...open, readonly: true }], { version: 'v1' })).toEqual({ version: 'v1' });
    });
});

describe('hasRequiredValues', () => {
    const setting = (rest: any) => [{ name: 'a', required: true, ...rest }];
    it.each([
        ['no settings', null, null, true], ['a broken schema', 'not json', null, true], ['a missing value', setting({}), {}, false],
        ['a default', setting({ defaultValue: 'x' }), {}, true], ['an empty list', setting({}), { a: [] }, false], ['zero and false', [...setting({}), { name: 'b', required: true }], { a: 0, b: false }, true],
        ['an optional setting', [{ name: 'a' }], {}, true], ['a hidden setting', setting({ visible: false }), {}, true],
        ['a setting another choice hides', [...setting({ visibleWhen: { mode: 'basic' } }), { name: 'mode', defaultValue: 'basic' }], { mode: 'oauth' }, true],
        ['a setting a default shows', [...setting({ visibleWhen: { mode: ['basic'] } }), { name: 'mode', defaultValue: 'basic' }], {}, false],
    ])('handles %s', (_name, schema: any, saved: any, expected) => {
        expect(hasRequiredValues(schema, saved)).toBe(expected);
    });
});

it('finds the secrets that saved values refer to', () => {
    const fields = [{ name: 'token', type: 'secret' }, { name: 'note', type: 'shortText' }];
    expect(secretKeysOf(fields, { token: '$A', note: '$B' })).toEqual(['A']);
    expect(secretKeysOf(null, null)).toEqual([]);
});

it('compares what schemas ask for, not their texts', () => {
    const field = { name: 'a', type: 'shortText', displayName: 'A' };
    expect(asksForTheSame([field], [{ type: 'shortText', name: 'a', description: 'Help' }])).toBe(true);
    expect(asksForTheSame([field], [{ ...field, required: true }])).toBe(false);
});

describe('AgentToolGroupService tool code', () => {
    const service: AgentToolGroupService = Object.create(AgentToolGroupService.prototype);
    const group = () => ({ id: 9, name: 'jira', tools: [{ id: 1, name: 'jira_search', status: 'active', sourceCode: 'print(1)' }] });
    const summary = { id: 9, name: 'jira', tools: [{ id: 1, name: 'jira_search', status: 'active' }] };
    afterEach(() => jest.restoreAllMocks());

    it('is left out of a list of groups, and everything else stays', async () => {
        jest.spyOn(CRUDService.prototype, 'find').mockResolvedValue({ meta: { totalRecords: 2 }, records: [group(), { id: 10, name: 'empty' }] });
        expect(await service.find({ limit: 10 })).toEqual({ meta: { totalRecords: 2 }, records: [summary, { id: 10, name: 'empty' }] });
    });

    it('is left out of a filtered list with the hub counts', async () => {
        jest.spyOn(CRUDService.prototype, 'find').mockResolvedValue({ meta: {}, records: [group()] });
        jest.spyOn(service as any, 'loadForHub').mockResolvedValue([{ ...group(), categories: [] }]);
        expect((await service.find({ search: 'jira', hubCounts: 'true' })).records).toEqual([summary]);
    });

    it('is left out of a single group', async () => {
        jest.spyOn(CRUDService.prototype, 'findOne').mockResolvedValue(group() as any);
        expect(await service.findOne(9)).toEqual(summary);
    });
});
