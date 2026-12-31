import { In } from 'typeorm';
import { ExternalConnectionExecutionService } from './external-connection-execution.service';
import { ExternalConnection } from '../entities/external-connection.entity';
import { ExternalConnectionProvider } from '../entities/external-connection-provider.entity';

const base = ['ExternalConnectionExecutionController.availableConnections', 'external-connection:provider:work-google:use',
    'external-connection:connection:support-mail:consume:read', 'external-connection:personal:consume:read'];
function setup(permissions = base) {
    const user = { id: 1, active: true, roles: [{ name: 'R', permissions: permissions.map(name => ({ name })) }] };
    const provider = { id: 12, slug: 'work-google', code: 'google', authenticationTypes: ['oauth2_authorization_code'] };
    const row = { id: 42, slug: 'support-mail', name: 'Support', provider, ownershipType: 'shared', status: 'connected', authenticationType: 'oauth2_authorization_code', externalAccountId: 'acc-1', externalAccountName: 'support@acme.test' };
    const providers = { find: jest.fn(async (_q: any) => [provider]) }, connections = { findAndCount: jest.fn(async (_q: any) => [[row], 1]) };
    const db: any = { manager: { findOne: async () => user }, getRepository: (type: any) => type === ExternalConnectionProvider ? providers : type === ExternalConnection ? connections : null };
    const svc = new ExternalConnectionExecutionService(db, {} as any, { getActiveUser: () => ({ sub: 1 }) } as any);
    return { svc, providers, connections, where: () => connections.findAndCount.mock.calls[0][0].where };
}
const shared = (list: any[]) => list.filter(w => w.ownershipType === 'shared');

describe('available connection filters', () => {
    it('returns the external account and no credentials', async () => {
        const result = await setup().svc.availableConnections();
        expect(result.records[0]).toMatchObject({ id: 42, slug: 'support-mail', externalAccountName: 'support@acme.test', canRead: true, canWrite: false });
    });
    it('finds one connection by slug or ID, within what the caller may use', async () => {
        const bySlug = setup(); await bySlug.svc.availableConnections(25, 0, { slug: 'support-mail' });
        for (const w of bySlug.where()) expect(w.slug).toBe('support-mail');
        // One condition per sign-in method.
        expect(shared(bySlug.where())).toHaveLength(2);
        const byId = setup(); await byId.svc.availableConnections(25, 0, { id: 42 });
        for (const w of byId.where()) expect(w.id).toBe(42);
        // The permission still applies next to the ID.
        for (const w of shared(byId.where())) expect(w.slug).toEqual(In(['support-mail']));
    });
    it('does not search shared connections for a slug the caller has no permission on', async () => {
        const h = setup(); await h.svc.availableConnections(25, 0, { slug: 'finance-mail' });
        expect(shared(h.where())).toHaveLength(0);
        for (const w of h.where()) expect(w).toMatchObject({ ownershipType: 'personal', userId: 1, slug: 'finance-mail' });
    });
    it('returns nothing, without a query that would match everything, when no condition is left', async () => {
        const h = setup(base.filter(p => !p.includes(':personal:')));
        await expect(h.svc.availableConnections(25, 0, { slug: 'finance-mail' })).resolves.toEqual({ records: [], meta: { totalRecords: 0, limit: 25, offset: 0 } });
        await expect(h.svc.availableConnections(25, 0, { ownershipType: 'personal' })).resolves.toMatchObject({ records: [] });
        expect(h.connections.findAndCount).not.toHaveBeenCalled();
    });
    it('filters by ownership, provider code and provider slug', async () => {
        const own = setup(); await own.svc.availableConnections(25, 0, { ownershipType: 'personal' });
        for (const w of own.where()) expect(w).toMatchObject({ ownershipType: 'personal', userId: 1 });
        const h = setup(); await h.svc.availableConnections(25, 0, { ownershipType: 'shared', providerCode: 'google', providerSlug: 'work-google' });
        expect(shared(h.where())).toHaveLength(h.where().length);
        expect(h.providers.find.mock.calls[0][0].where).toMatchObject({ isActive: true, code: 'google', slug: In(['work-google']) });
        const other = setup(); await other.svc.availableConnections(25, 0, { providerSlug: 'secret-provider' });
        expect(other.providers.find.mock.calls[0][0].where.slug).toEqual(In([]));
    });
    it('rejects malformed filters', async () => {
        const h = setup();
        for (const f of [{ id: 0 }, { id: NaN }, { slug: '*' }, { slug: '' }, { slug: ['a'] }, { providerCode: 'Google' }, { providerSlug: 'a--b' }, { ownershipType: 'all' }])
            await expect(h.svc.availableConnections(25, 0, f as any)).rejects.toThrow('Invalid connection filter');
        expect(h.connections.findAndCount).not.toHaveBeenCalled();
    });
});
