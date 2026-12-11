import { MenuItemMetadataService } from './menu-item-metadata.service';

describe('nested menu groups', () => {
    function build(readable: string[]) {
        const service: any = Object.create(MenuItemMetadataService.prototype);
        Object.defineProperty(service, 'crudHelperService', {
            value: { hasReadPermissionOnModel: (_user: any, model: string) => readable.includes(model) },
        });
        service.savedFiltersRepo = { findOne: async () => null };
        const root = { id: 1, name: 'agent-menu-item', displayName: 'Agent', action: null, parentMenuItem: null };
        const list = (id: number, name: string, model: string, parent: any) => ({
            id, name, displayName: name, parentMenuItem: parent, module: { name: 'solid-core' },
            action: { id, name: `${name}-action`, type: 'solid', model: { singularName: model }, view: { type: 'list' } },
        });
        const library = { id: 2, name: 'library', displayName: 'Library', action: null, parentMenuItem: root, module: { name: 'solid-core' } };
        const settings = { id: 3, name: 'settings', displayName: 'Settings', action: null, parentMenuItem: root, module: { name: 'solid-core' } };
        const items = [root, library, settings, list(4, 'tools', 'agentToolRegistry', library), list(5, 'memories', 'agentUserMemory', settings)];
        return service.buildMenuTree([root], items, { roles: ['Admin'] });
    }

    it('shows grouping items with their visible children', async () => {
        const [agent] = await build(['agentToolRegistry', 'agentUserMemory']);
        expect(agent.children.map((group: any) => [group.title, group.children.map((item: any) => item.title)]))
            .toEqual([['Library', ['tools']], ['Settings', ['memories']]]);
    });

    it('drops a grouping item when nothing inside it is visible', async () => {
        const [agent] = await build(['agentToolRegistry']);
        expect(agent.children.map((group: any) => group.title)).toEqual(['Library']);
    });
});
