import { MenuItemMetadataService } from './menu-item-metadata.service';
import type { MenuItemMetadata } from '../entities/menu-item-metadata.entity';
import coreMetadata from '../seeders/seed-data/solid-core-metadata.json';

function findMenus(items: Partial<MenuItemMetadata>[], canRead = () => true) {
  const query = {
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(items),
  };
  const service = Object.assign(Object.create(MenuItemMetadataService.prototype), {
    repo: { createSecurityRuleAwareQueryBuilder: jest.fn().mockResolvedValue(query) },
    savedFiltersRepo: { findOne: jest.fn().mockResolvedValue({ id: 18 }) },
  });
  Object.defineProperty(service, 'crudHelperService', { value: { hasReadPermissionOnModel: canRead } });
  return service.findUserMenus({ roles: ['Admin'] });
}

describe('menu groups', () => {
  const core = { name: 'solid-core', displayName: 'Solid Core', menuIconUrl: 'media-files-storage/solid-core-menu-icon.png' } as MenuItemMetadata['module'];
  const registry = { name: 'thing7-agent-registry', displayName: 'Thing7 Agent Registry' } as MenuItemMetadata['module'];
  const app = { id: 10, name: 'app-builder-menu-group', displayName: 'App Builder', sequenceNumber: 1, iconName: core.menuIconUrl } as MenuItemMetadata;
  const agentIcon = 'media-files-storage/agent-builder-menu-icon.png';
  const agent = { id: 11, name: 'agent-builder-menu-group', displayName: 'Agent Builder', sequenceNumber: 2, iconName: agentIcon } as MenuItemMetadata;

  it('seeds the group records and references them by name', () => {
    const menusByName = new Map(coreMetadata.menus.map(item => [item.name, item]));
    expect(menusByName.get(app.name)).toMatchObject({ displayName: app.displayName, sequenceNumber: 1, iconName: core.menuIconUrl });
    expect(menusByName.get(agent.name)).toMatchObject({ displayName: agent.displayName, sequenceNumber: 2, iconName: agentIcon });
    expect(menusByName.has('agent-menu-item')).toBe(false);
    expect(menusByName.get('agentRegistry-menu-item')).toMatchObject({
      menuGroupUserKey: agent.name,
      parentMenuItemUserKey: '',
    });
    for (const item of coreMetadata.menus.filter(item => item.name !== app.name && item.name !== agent.name)) {
      expect([app.name, agent.name]).toContain(item.menuGroupUserKey);
      if (item.parentMenuItemUserKey) {
        expect(menusByName.get(item.parentMenuItemUserKey)?.menuGroupUserKey).toBe(item.menuGroupUserKey);
      }
    }
  });

  it('defines menu group as a nullable relation to a menu item', () => {
    const model = coreMetadata.moduleMetadata.models.find(model => model.singularName === 'menuItemMetadata');
    expect(model.fields.find(field => field.name === 'menuGroup')).toMatchObject({
      type: 'relation',
      relationCoModelSingularName: 'menuItemMetadata',
      required: false,
    });
  });

  it('orders groups alongside ungrouped modules and preserves links, filters, and nested items', async () => {
    const appFolder = { id: 2, module: core, menuGroup: app, name: 'layout-menu-item' } as MenuItemMetadata;
    const custom = { id: 5, name: 'home', type: 'custom', customComponent: '/admin/home' } as MenuItemMetadata['action'];
    const solid = {
      id: 6,
      name: 'agent-list-action',
      type: 'solid',
      model: { singularName: 'agentRegistry' },
      view: { type: 'list', layout: JSON.stringify({ attrs: { defaultSavedFilter: 'active' } }) },
    } as MenuItemMetadata['action'];

    const menus = await findMenus([
      { id: 1, module: core, menuGroup: agent, name: 'agent-list-menu', action: solid },
      appFolder,
      { id: 3, module: core, parentMenuItem: appFolder, name: 'layout-home-menu', action: custom },
      { id: 4, module: registry, name: 'registry-home-menu', action: custom },
    ]);

    expect(menus.map(menu => menu.title)).toEqual(['App Builder', 'Agent Builder', 'Thing7 Agent Registry']);
    expect(menus[0].icon).toBe(core.menuIconUrl);
    expect(menus[0]).not.toHaveProperty('iconName');
    expect(menus[1].icon).toBe(agentIcon);
    expect(menus[1]).not.toHaveProperty('iconName');
    expect(menus[0].children[0].children[0].path).toBe('/admin/home?menuItemId=3&menuItemName=layout-home-menu&actionId=5&actionName=home');
    expect(menus[1].children[0].path).toBe('/admin/core/solid-core/agent-registry/list?menuItemId=1&menuItemName=agent-list-menu&actionId=6&actionName=agent-list-action&savedQuery=18');
    expect(menus[2]).toMatchObject({ key: 'thing7-agent-registry', children: [{ key: 'registry-home-menu' }] });
  });

  it('keeps children with their parent and shows ungrouped roots under the module name', async () => {
    const testing = { name: 'testing', displayName: 'Testing' } as MenuItemMetadata['module'];
    const ui = { id: 20, name: 'ui-testing', displayName: 'UI Testing', sequenceNumber: 1 } as MenuItemMetadata;
    const parent = { id: 1, name: 'parent', module: testing, menuGroup: ui } as MenuItemMetadata;
    const menus = await findMenus([
      parent,
      { id: 2, name: 'same-group', module: testing, parentMenuItem: parent, menuGroup: ui },
      { id: 3, name: 'different-group', module: testing, parentMenuItem: parent, menuGroup: agent },
      { id: 4, name: 'no-group', module: testing, parentMenuItem: parent },
      { id: 5, name: 'ungrouped-root', module: testing },
    ]);

    expect(menus.map(menu => menu.title)).toEqual(['UI Testing', 'Testing']);
    expect(menus[0].children[0].children.map(child => child.key)).toEqual(['same-group', 'different-group', 'no-group']);
    expect(menus[1].children.map(child => child.key)).toEqual(['ungrouped-root']);
  });

  it('keeps unreadable grouped items and children of unavailable parents out of the sidebar', async () => {
    const hiddenParent = { id: 2 } as MenuItemMetadata;
    const menus = await findMenus([
      { id: 1, module: core, menuGroup: agent, name: 'restricted', action: { type: 'solid', model: { singularName: 'agentRegistry' } } as MenuItemMetadata['action'] },
      { id: 3, module: core, menuGroup: agent, name: 'hidden-child', parentMenuItem: hiddenParent },
      { id: 4, module: registry, name: 'registry-root' },
    ], () => false);
    expect(menus.map(menu => menu.key)).toEqual(['thing7-agent-registry']);
  });
});
