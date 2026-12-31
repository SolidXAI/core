import { AgentToolGroupService, markToolGroupsNotConfigured } from './agent-tool-group.service';
import { asksForTheSame, hasRequiredValues, secretKeysOf, keepFittingValues } from '../helpers/agent-tool-group-configuration';
import { ExternalConnection } from '../entities/external-connection.entity';
import { AgentTool } from '../entities/agent-tool.entity';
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
        Object.assign(service, { repo: { findOne: jest.fn(async () => saved) }, entityManager: { getRepository: () => ({ find: async () => [] }) } });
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
        Object.assign(service, { repo: { findOne: async () => saved }, entityManager: { getRepository: (entity: any) => entity === AgentTool ? { find: async () => [] } : secrets } });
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

    it('is left out of a single group', async () => {
        jest.spyOn(CRUDService.prototype, 'findOne').mockResolvedValue(group() as any);
        expect(await service.findOne(9)).toEqual(summary);
    });
});

describe('AgentToolGroupService links the secrets of saved settings', () => {
    const group = { id: 5, configurationSchema: schema, configurationValues: values };
    const linkGroupSecrets = jest.fn(async (_agentId: number, _group: any) => ['ACME_TOKEN']);
    const findLinks = jest.fn(async (_options: any) => [{ agentRegistry: { id: 7 } }, { agentRegistry: { id: 7 } }, { agentRegistry: { id: 8 } }]);
    const service: AgentToolGroupService = Object.create(AgentToolGroupService.prototype);
    Object.assign(service, {
        repo: { findOne: async () => group }, agentSecretService: { linkGroupSecrets },
        entityManager: { getRepository: (entity: any) => entity === AgentTool ? { find: findLinks } : { find: async () => [{ key: 'ACME_TOKEN' }] } },
    });
    beforeEach(() => {
        jest.spyOn(CRUDService.prototype, 'update').mockResolvedValue({ id: 5 } as any);
        linkGroupSecrets.mockClear();
    });
    afterEach(() => jest.restoreAllMocks());

    it('to every agent that has one of its tools, once per agent', async () => {
        await service.update(5, { configurationValues: JSON.stringify(values) }, [], true);
        expect(findLinks.mock.calls[0][0].where).toEqual({ agentToolRegistry: { toolGroup: { id: 5 } } });
        expect(linkGroupSecrets.mock.calls).toEqual([[7, group], [8, group]]);
    });

    it('but not when something else about the group is saved', async () => {
        await service.update(5, { title: 'Acme' }, [], true);
        expect(linkGroupSecrets).not.toHaveBeenCalled();
    });
});

describe('AgentToolGroupService delete', () => {
    let spies: jest.SpyInstance[];
    beforeEach(() => {
        spies = [
            jest.spyOn(CRUDService.prototype, 'delete').mockResolvedValue('deleted' as any),
            jest.spyOn(CRUDService.prototype, 'deleteMany').mockResolvedValue('deleted' as any),
        ];
    });
    afterEach(() => spies.forEach((spy) => spy.mockRestore()));

    function serviceWith(builtInTool: any) {
        const service: AgentToolGroupService = Object.create(AgentToolGroupService.prototype);
        return Object.assign(service, { entityManager: { getRepository: () => ({ findOne: async () => builtInTool }) } });
    }

    it('refuses groups with built-in tools', async () => {
        const service = serviceWith({ id: 1, toolGroup: { title: 'Browser' } });
        await expect(service.delete(5)).rejects.toThrow('"Browser" has built-in tools');
        await expect(service.deleteMany([5, 6])).rejects.toThrow('"Browser" has built-in tools');
        spies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
    });

    it('deletes the other groups', async () => {
        await expect(serviceWith(null).delete(5)).resolves.toBe('deleted');
        await expect(serviceWith(null).deleteMany([5])).resolves.toBe('deleted');
    });
});

describe('AgentToolGroupService shared connections', () => {
    const connectionSchema = [{ name: 'mailbox', type: 'sharedExternalConnection', providerCode: 'google' }];
    const shared = { ownershipType: 'shared', provider: { code: 'google', isActive: true } };
    beforeEach(() => { jest.spyOn(CRUDService.prototype, 'update').mockImplementation(async (_id: number, dto: any) => dto); });
    afterEach(() => jest.restoreAllMocks());
    async function save(dto: any, connection: any = shared, group: any = { id: 5, configurationSchema: JSON.stringify(connectionSchema), configurationValues: '{"mailbox":"support-mail"}' }): Promise<any> {
        const service: AgentToolGroupService = Object.create(AgentToolGroupService.prototype);
        Object.assign(service, { repo: { findOne: async () => group }, entityManager: { getRepository: (entity: any) => entity === ExternalConnection ? { findOne: async () => connection } : { find: async () => [] } } });
        return service.update(5, dto, [], true);
    }
    const choose = (mailbox: unknown) => ({ configurationValues: JSON.stringify({ mailbox }) });

    it('accepts a shared connection of the right provider', async () => {
        expect((await save(choose('support-mail'))).configured).toBe(true);
    });
    it('refuses anything else, with one answer that does not reveal personal connections', async () => {
        const refused = 'Setting mailbox must be the slug of a shared google connection.';
        await expect(save(choose('support-mail'), null)).rejects.toThrow(refused);
        await expect(save(choose('support-mail'), { ...shared, ownershipType: 'personal' })).rejects.toThrow(refused);
        await expect(save(choose('support-mail'), { ...shared, provider: { code: 'github', isActive: true } })).rejects.toThrow(refused);
        for (const value of [12, { slug: 'support-mail' }, 'Not a slug']) await expect(save(choose(value))).rejects.toThrow(refused);
    });
    it('is not set up while the provider is off, and ignores whether the connection is signed in', async () => {
        expect((await save(choose('support-mail'), { ...shared, provider: { code: 'google', isActive: false } })).configured).toBe(false);
        expect((await save(choose('support-mail'), { ...shared, status: 'expired' })).configured).toBe(true);
    });
    it('is set up without a connection, unless the setting is required', async () => {
        expect((await save({ configurationValues: '{}' }, null)).configured).toBe(true);
        expect((await save({ configurationSchema: JSON.stringify([{ ...connectionSchema[0], required: true }]), configurationValues: '{}' }, null)).configured).toBe(false);
    });
    it('drops the saved connection when the provider changes, and keeps it otherwise', async () => {
        const next = (change: any) => save({ configurationSchema: JSON.stringify([{ ...connectionSchema[0], ...change }]) });
        expect(JSON.parse((await next({ providerCode: 'github' })).configurationValues)).toEqual({});
        expect(JSON.parse((await next({ displayName: 'Mailbox' })).configurationValues)).toEqual({ mailbox: 'support-mail' });
    });
    it('refuses a connection setting without a usable provider, or with a default', async () => {
        for (const change of [{ providerCode: undefined }, { providerCode: 'nope' }, { defaultValue: 'support-mail' }])
            await expect(save({ configurationSchema: JSON.stringify([{ ...connectionSchema[0], ...change }]) })).rejects.toThrow('Setting mailbox');
    });
});
