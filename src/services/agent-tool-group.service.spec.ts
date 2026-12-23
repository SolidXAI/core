import { AgentToolGroupService } from './agent-tool-group.service';
import { isConfigured } from '../helpers/agent-tool-group-configuration';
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

describe('AgentToolGroupService.find', () => {
    const required = [{ name: 'token', type: 'secret', required: true }];
    const groups = [
        { id: 1, name: 'jira', title: 'Jira', configurationSchema: JSON.stringify(required), configurationValues: '{"token":"$JIRA"}', categories: [{ id: 7 }, { id: 8 }], tools: [{ name: 'search_issues', type: 'custom' }] },
        { id: 2, name: 'browser', title: 'Browser', categories: [{ id: 8 }], tools: [{ name: 'browser_open', type: 'solidx' }] },
        { id: 3, name: 'mixed', title: 'Mixed', configurationSchema: required, configurationValues: { token: ' ' }, categories: [], tools: [{ name: 'a', type: 'solidx' }, { name: 'b', description: 'Sends MAIL', type: 'custom' }] },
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

describe('isConfigured', () => {
    const setting = (rest: any) => [{ name: 'a', required: true, ...rest }];
    it.each([
        ['no settings', null, null, false], ['a broken schema', 'not json', null, false], ['a missing value', setting({}), {}, false],
        ['a default', setting({ defaultValue: 'x' }), {}, true], ['an empty list', setting({}), { a: [] }, false], ['zero and false', [...setting({}), { name: 'b', required: true }], { a: 0, b: false }, true],
        ['an optional setting', [{ name: 'a' }], {}, true], ['a hidden setting', setting({ visible: false }), {}, true],
        ['a setting another choice hides', [...setting({ visibleWhen: { mode: 'basic' } }), { name: 'mode', defaultValue: 'basic' }], { mode: 'oauth' }, true],
        ['a setting a default shows', [...setting({ visibleWhen: { mode: ['basic'] } }), { name: 'mode', defaultValue: 'basic' }], {}, false],
    ])('handles %s', (_name, schema: any, saved: any, expected) => {
        expect(isConfigured(schema, saved)).toBe(expected);
    });
});
