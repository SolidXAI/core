import { AgentConfigCatalogService } from './agent-config-version.service';
import { CRUDService } from './crud.service';

class CatalogService extends AgentConfigCatalogService<any> {}

function fixture(type: string) {
  const markDraft = jest.fn();
  const query: any = { update: () => query, set: () => query, whereInIds: () => query, andWhere: () => query, execute: markDraft };
  const entityManager = {
    getRepository: () => ({ find: async () => [{ agentRegistry: { id: 7 } }] }),
    createQueryBuilder: () => query,
  };
  const repo = { find: async () => type === 'solidx' ? [{ id: 1 }] : [] };
  const save = jest.spyOn(CRUDService.prototype, 'update').mockResolvedValue({ id: 1 } as any);
  return { service: new CatalogService(entityManager as any, repo as any, 'agentSkillRegistry', {} as any, class {}, 'agentSkillRegistry'), save, markDraft };
}

afterEach(() => jest.restoreAllMocks());

it('lets people rename a built-in record, and nothing else', async () => {
  const { service, save } = fixture('solidx');
  await service.update(1, { displayName: 'Web research' }, [], true);
  expect(save).toHaveBeenCalledTimes(1);
  await expect(service.update(1, { displayName: 'Web research', description: 'New' }, [], true)).rejects.toThrow('cannot be modified');
  await expect(service.update(1, { displayName: 'Web research' }, [], false)).rejects.toThrow('cannot be modified');
  expect(save).toHaveBeenCalledTimes(1);
});

it('keeps live agents live when only the display name changes', async () => {
  const { service, markDraft } = fixture('custom');
  await service.update(1, { displayName: null }, [], true);
  expect(markDraft).not.toHaveBeenCalled();
  await service.update(1, { displayName: 'Refunds', description: 'New' }, [], true);
  expect(markDraft).toHaveBeenCalled();
});
