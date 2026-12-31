import { AgentRegistryService } from '../services/agent-registry.service';
import { CRUDService } from '../services/crud.service';
import { AgentToolGroup } from '../entities/agent-tool-group.entity';
import { assertConnectionInputs, normalizeAgentRequiredInputs } from './agent-required-inputs';

const mailbox = { name: 'mailbox', description: 'Mailbox', dataType: 'externalConnection', providerCode: 'google', access: 'write', fills: { toolGroup: 'gmail', setting: 'mailbox' }, defaultValue: 'support-mail', optional: false };
const normalize = (...inputs: any[]) => JSON.parse(normalizeAgentRequiredInputs(inputs));
function manager(over: { schema?: any; connection?: any } = {}): any {
    const group = 'schema' in over ? over.schema && { configurationSchema: over.schema } : { configurationSchema: JSON.stringify([{ name: 'mailbox', type: 'sharedExternalConnection', providerCode: 'google' }]) };
    const connection = 'connection' in over ? over.connection : { ownershipType: 'shared', provider: { code: 'google', isActive: true } };
    const builder: any = { update: () => builder, set: () => builder, where: () => builder, whereInIds: () => builder, andWhere: () => builder, execute: async () => ({}) };
    return { createQueryBuilder: () => builder, getRepository: jest.fn((e: any) => ({ findOne: jest.fn(async () => e === AgentToolGroup ? group ?? null : connection) })) };
}

describe('external connection inputs', () => {
    it('keeps their properties and defaults to read access', () => {
        expect(normalize(mailbox)).toEqual([mailbox]);
        const { access: _a, defaultValue: _d, ...rest } = mailbox;
        expect(normalize(rest)[0]).toMatchObject({ access: 'read', defaultValue: null, fills: mailbox.fills });
    });
    it('leaves other inputs as they were', () => {
        expect(normalize({ name: 'count', dataType: 'integer', defaultValue: 3, providerCode: 'google', fills: {} }))
            .toEqual([{ name: 'count', description: '', dataType: 'integer', defaultValue: 3, optional: false }]);
    });
    it.each([
        ['no provider', { providerCode: undefined }], ['an unknown provider', { providerCode: 'nope' }], ['an inherited key as provider', { providerCode: 'constructor' }],
        ['another access', { access: 'admin' }], ['no setting to fill', { fills: undefined }], ['half a setting to fill', { fills: { toolGroup: 'gmail' } }],
        ['an ID as default', { defaultValue: 12 }], ['a malformed slug as default', { defaultValue: 'Not a slug' }],
    ])('refuses %s', (_name, change) => { expect(() => normalize({ ...mailbox, ...change })).toThrow(); });
    it('allows one input per tool group setting', () => {
        expect(() => normalize(mailbox, { ...mailbox, name: 'second' })).toThrow('Only one input can fill gmail.mailbox');
        expect(normalize(mailbox, { ...mailbox, name: 'second', fills: { toolGroup: 'gmail', setting: 'archive' } })).toHaveLength(2);
    });
    it('checks the setting and the default connection against what exists', async () => {
        const text = normalizeAgentRequiredInputs([mailbox]), check = (m: any) => assertConnectionInputs(m, text);
        await expect(check(manager())).resolves.toBeUndefined();
        await expect(check(manager({ schema: null }))).rejects.toThrow('not a google connection setting');
        await expect(check(manager({ schema: [{ name: 'mailbox', type: 'shortText' }] }))).rejects.toThrow('not a google connection setting');
        await expect(check(manager({ schema: [{ name: 'mailbox', type: 'sharedExternalConnection', providerCode: 'github' }] }))).rejects.toThrow('not a google connection setting');
        const answers = await Promise.all([null, { ownershipType: 'personal', provider: { code: 'google' } }, { ownershipType: 'shared', provider: { code: 'github' } }]
            .map(connection => check(manager({ connection })).catch(e => e.message)));
        // The same words each time, so nobody's personal connection can be discovered.
        expect(new Set(answers)).toEqual(new Set(['The default of input mailbox must be the slug of a shared google connection.']));
    });
    it('does not touch the database for agents without connection inputs', async () => {
        const m = manager(); await assertConnectionInputs(m, normalizeAgentRequiredInputs([{ name: 'x' }])); expect(m.getRepository).not.toHaveBeenCalled();
    });
});

describe('AgentRegistryService connection inputs', () => {
    afterEach(() => jest.restoreAllMocks());
    function service(requiredInputs: string, entityManager: any) {
        jest.spyOn(CRUDService.prototype, 'update').mockImplementation(async (id: number, dto: any) => ({ id, ...dto }) as any);
        jest.spyOn(CRUDService.prototype, 'create').mockImplementation(async (dto: any) => dto);
        const s: AgentRegistryService = Object.create(AgentRegistryService.prototype);
        return Object.assign(s, { entityManager, repo: { findOne: async () => ({ id: 1, name: 'mail', requiredInputs }) } });
    }
    const broken = () => manager({ schema: null });
    it('refuses a new or changed input that cannot work, but not one that was already saved', async () => {
        const text = normalizeAgentRequiredInputs([mailbox]);
        await expect(service('[]', broken()).create({ name: 'mail', requiredInputs: [mailbox] })).rejects.toThrow('not a google connection setting');
        await expect(service('[]', broken()).update(1, { requiredInputs: text }, [], true)).rejects.toThrow('not a google connection setting');
        await expect(service(text, broken()).update(1, { requiredInputs: text, title: 'New' }, [], true)).resolves.toBeDefined();
        expect(CRUDService.prototype.update).toHaveBeenLastCalledWith(1, expect.objectContaining({ title: 'New' }), [], true, {}, false);
        await expect(service('[]', manager()).update(1, { requiredInputs: text }, [], true)).resolves.toBeDefined();
        expect(CRUDService.prototype.update).toHaveBeenLastCalledWith(1, expect.objectContaining({ requiredInputs: text }), [], true, {}, false);
    });
});
