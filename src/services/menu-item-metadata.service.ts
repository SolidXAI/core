import { Injectable } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ModuleRef } from "@nestjs/core";
import { EntityManager } from 'typeorm';
import { CRUDService } from 'src/services/crud.service';


import { MenuItemMetadata } from '../entities/menu-item-metadata.entity';
import { UpdateMenuItemMetadataDto } from '../dtos/update-menu-item-metadata.dto';
import { ActiveUserData } from 'src/interfaces/active-user-data.interface';
import { kebabCase } from 'lodash';
import { MenuItemMetadataRepository } from 'src/repository/menu-item-metadata.repository';
import { SavedFiltersRepository } from 'src/repository/saved-filters.repository';
import { PUBLIC_MEDIA_URL_PREFIX } from './file/media-storage-paths';

@Injectable()
export class MenuItemMetadataService extends CRUDService<MenuItemMetadata> {
  constructor(
    @InjectEntityManager()
    readonly entityManager: EntityManager,
    // @InjectRepository(MenuItemMetadata, 'default')
    // readonly repo: Repository<MenuItemMetadata>,
    readonly repo: MenuItemMetadataRepository,
    readonly savedFiltersRepo: SavedFiltersRepository,
    readonly moduleRef: ModuleRef

  ) {
    super(entityManager, repo, 'menuItemMetadata', 'solid-core', moduleRef);
  }


  async findOneByUserKey(name: string, relations = {}) {
    const entity = await this.repo.findOne({
      where: {
        name: name,
      },
      relations: relations,
    });
    return entity;
  }

  async upsert(updateSolidMenuItemDto: UpdateMenuItemMetadataDto) {
    // Leave out all the extra attributes only keep the ones we are interested in updating.
    const { moduleUserKey, menuGroupUserKey, parentMenuItemUserKey, actionUserKey, rolesIds, rolesCommand, ...cleanUpdateSolidMenuItemDto } = updateSolidMenuItemDto;

    // First check if module already exists using name
    const existingMenuItem = await this.repo.findOne({
      where: {
        name: updateSolidMenuItemDto.name
      },
      relations: ["roles"]
    });

    // if found
    if (existingMenuItem) {
      // TODO: This is very slow disabling this for now..
      // const updatedSolidActionDto = { ...existingMenuItem, ...cleanUpdateSolidMenuItemDto };
      // return this.repo.save(updatedSolidActionDto);
    }
    // if not found - create new 
    else {
      // @ts-ignore
      const moduleMetadata = this.repo.create(cleanUpdateSolidMenuItemDto);
      return this.repo.save(moduleMetadata);
    }
  }


  async findUserMenus(activeUser: ActiveUserData) {
    if (!activeUser.roles.length) return [];

    const qb = await this.repo.createSecurityRuleAwareQueryBuilder('menuItem');

    const menuItems = await qb
      .leftJoinAndSelect('menuItem.module', 'module')
      .leftJoinAndSelect('menuItem.menuGroup', 'menuGroup')
      .leftJoinAndSelect('menuItem.parentMenuItem', 'parentMenuItem')
      .leftJoinAndSelect('menuItem.action', 'action')
      .leftJoinAndSelect('action.model', 'model') // Join the model relation of action
      .leftJoinAndSelect('action.view', 'view') // Join the view relation of action
      .leftJoinAndSelect('menuItem.roles', 'roles')
      .where('roles.name IN (:...roleNames)', { roleNames: activeUser.roles })
      .andWhere(query => {
        const members = query.subQuery()
          .select('1')
          .from(MenuItemMetadata, 'groupMember')
          .where('groupMember.menuGroup = menuItem.id')
          .getQuery();
        // A menu used as a group is rendered through its members.
        return `(menuItem.action IS NOT NULL OR menuItem.parentMenuItem IS NOT NULL OR NOT EXISTS ${members})`;
      })
      .addOrderBy('module.menuSequenceNumber', 'ASC')
      .addOrderBy('menuItem.sequenceNumber', 'ASC')
      .getMany();

    const menu = [];
    const menusByModule = new Map<string, MenuItemMetadata[]>();
    for (const item of menuItems) {
      const items = menusByModule.get(item.module.name) ?? [];
      items.push(item);
      menusByModule.set(item.module.name, items);
    }

    for (const items of menusByModule.values()) {
      const module = items[0].module;
      const moduleKey = module.name.toLowerCase().replace(/\s+/g, '-');
      const childrenByParent = new Map<number, MenuItemMetadata[]>();
      const rootsByGroup = new Map<number | null, { group: MenuItemMetadata | null; roots: MenuItemMetadata[] }>();
      for (const item of items) {
        if ((item.parentMenuItem || item.menuGroup) && item.action?.type === 'solid' &&
            !this.crudHelperService.hasReadPermissionOnModel(activeUser, item.action.model.singularName)) {
          continue;
        }

        if (item.parentMenuItem) {
          const siblings = childrenByParent.get(item.parentMenuItem.id) ?? [];
          siblings.push(item);
          childrenByParent.set(item.parentMenuItem.id, siblings);
          continue;
        }

        // A root's group determines the section for its entire parent/child tree.
        const group = item.menuGroup ?? null;
        const groupId = group?.id ?? null;
        const section = rootsByGroup.get(groupId) ?? { group, roots: [] };
        section.roots.push(item);
        rootsByGroup.set(groupId, section);
      }

      const sections = [...rootsByGroup.values()].sort((a, b) =>
        (a.group?.sequenceNumber ?? Number.MAX_SAFE_INTEGER) -
        (b.group?.sequenceNumber ?? Number.MAX_SAFE_INTEGER));
      for (const { group, roots } of sections) {
        const groupIcon = group?.iconName;
        const usesMediaIcon = groupIcon?.replace(/^\//, '').startsWith(`${PUBLIC_MEDIA_URL_PREFIX}/`);
        menu.push({
          title: group ? group.displayName || group.name : module.displayName,
          key: group ? `menu-group:${moduleKey}:${group.name}` : moduleKey,
          ...(group ? { moduleKey } : {}),
          ...(groupIcon && !usesMediaIcon ? { iconName: groupIcon } : {}),
          children: await this.buildMenuTree(roots, childrenByParent, activeUser),
          icon: usesMediaIcon ? groupIcon : module.menuIconUrl,
        });
      }
    }

    return menu;
  }

  private async buildMenuTree(
    rootItems: MenuItemMetadata[],
    childrenByParent: Map<number, MenuItemMetadata[]>,
    activeUser: ActiveUserData,
  ): Promise<any[]> {
    return Promise.all(
      rootItems.map(async rootItem => {
        const children = childrenByParent.get(rootItem.id) ?? [];
        const menuItemId = rootItem?.id ?? "";
        const menuItemName = rootItem?.name ?? "";
        const actionId = rootItem?.action?.id ?? "";
        const actionName = rootItem?.action?.name ?? "";
        // TODO: We should specify path only if there are no more children present. 
        // For now adding path everywhere. 
        let path = '';

        const layout = rootItem?.action?.view && rootItem?.action?.view?.layout ? JSON.parse(rootItem?.action?.view?.layout) : null
        let savedFilterId = null;
        if (layout && layout?.attrs?.defaultSavedFilter) {
          const savedFilter = await this.savedFiltersRepo.findOne({
            where: {
              name: layout?.attrs?.defaultSavedFilter,
              isPrivate: false
            },
          });
          if (savedFilter) {
            savedFilterId = savedFilter.id
          }
        }
        if (rootItem.action && rootItem.action.type === 'custom') {
          path = `${rootItem.action.customComponent}?menuItemId=${menuItemId}&menuItemName=${menuItemName}&actionId=${actionId}&actionName=${actionName}${savedFilterId ? `&savedQuery=${savedFilterId}` : ''}`;
        }
        if (rootItem.action && rootItem.action.type === 'solid') {
          if (this.crudHelperService.hasReadPermissionOnModel(activeUser, rootItem.action.model.singularName)) {
            // TODO: Here we are assuming that we will always take the user to collection view of a model. 
            // We can make provision to take them other views also in the future. 
            // path = `/admin/core/${rootItem.module.name}/${rootItem.action.model.singularName}/${rootItem.action.view.name}`;
            path = `/admin/core/${rootItem.module.name}/${kebabCase(rootItem.action?.model?.singularName ?? 'unknown')}/${rootItem.action?.view?.type ?? 'list'}?menuItemId=${menuItemId}&menuItemName=${menuItemName}&actionId=${actionId}&actionName=${actionName}${savedFilterId ? `&savedQuery=${savedFilterId}` : ''}`;

          }
        }

        // We are not checking for empty path coz, this is required for parent menu items.
        const data = {
          title: rootItem.displayName || rootItem.name,
          path: path,
          key: rootItem.name.toLowerCase().replace(/\s+/g, '-'),
          icon: rootItem.iconName,
          // iconVariant : rootItem.iconVariant
          isSystem: (rootItem.action?.model?.isSystem ?? false) || rootItem.module?.name === "solid-core",
        }
        if (children.length > 0) {
          data["children"] = await this.buildMenuTree(children, childrenByParent, activeUser);
        }
        return data;

      }));
  }


}
