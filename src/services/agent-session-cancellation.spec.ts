import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AgentSessionService } from './agent-session.service';
import { AgentSessionController } from '../controllers/agent-session.controller';
import { ShowSoftDeleted } from '../enums/show-soft-deleted.enum';

const admin: any = { sub: 1, roles: ['Admin'] };
const filter = { $and: [{ agent: { id: { $eq: 7 } } }, { status: { $in: ['running', 'completed'] } }] };

function matches(row: any, filters: any): boolean {
  if (filters.$and) return filters.$and.every((item: any) => matches(row, item));
  return Object.entries(filters).every(([key, value]: [string, any]) => {
    if (value.$eq !== undefined) return row[key] === value.$eq;
    if (value.$gt !== undefined) return row[key] > value.$gt;
    if (value.$lte !== undefined) return row[key] <= value.$lte;
    if (value.$in) return value.$in.includes(row[key]);
    return matches(row[key], value);
  });
}

function fixture() {
  const service = Object.create(AgentSessionService.prototype) as AgentSessionService;
  const rows = Array.from({ length: 550 }, (_, index) => ({
    id: index + 1, sessionId: `session-${index + 1}`, agent: { id: 7 }, deletedAt: null,
    status: index < 500 ? 'running' : 'completed', runtime: index < 450 || index >= 500 ? 'agentHub' : 'solidx',
  }));
  rows.push({ ...rows[0], id: 700, sessionId: 'unrelated', agent: { id: 8 } });
  const find = jest.fn(async (query: any, context: any) => {
    expect(context.activeUser).toBe(admin);
    const records = rows.filter((row) => matches(row, query.filters));
    records.sort((a, b) => query.sort[0] === 'id:desc' ? b.id - a.id : a.id - b.id);
    return { records: records.slice(query.offset, query.offset + query.limit).map((row) => ({ ...row })) };
  });
  service.find = find;
  return { service, rows, find };
}

describe('matching session cancellation', () => {
  it('counts every filtered page by status using the secured list finder', async () => {
    const { service, find } = fixture();
    const result = await service.previewMatchingCancellation({ filters: filter, showSoftDeleted: ShowSoftDeleted.INCLUSIVE, locale: 'en' }, admin);
    expect(result).toEqual({ requested: 550, eligible: 450, skipped: 100, eligibleStatuses: { running: 450 }, keptStatuses: { running: 50, completed: 50 } });
    expect(find.mock.calls.length).toBe(4);
    for (const [query] of find.mock.calls) {
      expect(query.showSoftDeleted).toBe('inclusive');
      expect(query.locale).toBe('en');
      expect(query.offset).toBe(0);
    }
  });

  it('cancels across pages without skipping rows as the status filter shrinks', async () => {
    const { service, rows, find } = fixture();
    const cancel = jest.fn(async (ids: string[]) => {
      rows.forEach((row) => { if (ids.includes(row.sessionId)) row.status = 'cancelled'; });
      if (cancel.mock.calls.length === 1) rows.push({ ...rows[0], id: 9999, status: 'running', sessionId: 'new-arrival' });
      return { cancelled: ids.length };
    });
    const result = await service.cancelMatchingSessions({ filters: filter, offset: 400, limit: 1 } as any, admin, cancel);
    expect(result).toEqual({ requested: 550, cancelled: 450, skipped: 100 });
    expect(cancel.mock.calls.map(([ids]) => ids.length)).toEqual([200, 200, 50]);
    expect(new Set(cancel.mock.calls.flatMap(([ids]) => ids)).size).toBe(450);
    expect(rows.find((row) => row.sessionId === 'new-arrival')?.status).toBe('running');
    expect(rows.find((row) => row.sessionId === 'unrelated')?.status).toBe('running');
    expect(find.mock.calls.every(([query]) => query.offset === 0)).toBe(true);
  });

  it('uses actual runtime cancellation counts when sessions finish during the operation', async () => {
    const { service } = fixture();
    const result = await service.cancelMatchingSessions({ filters: filter }, admin, async (ids) => ({ cancelled: ids.length - 1 }));
    expect(result).toEqual({ requested: 550, cancelled: 447, skipped: 103 });
  });

  it.each([undefined, {}, { filters: {} }, { filters: { $and: [] } }, { filters: { status: { value: null, matchMode: 'equals' } } }])('rejects an unfiltered matching request %j', async (query) => {
    const { service, find } = fixture();
    await expect(service.previewMatchingCancellation(query as any, admin)).rejects.toBeInstanceOf(BadRequestException);
    const cancel = jest.fn();
    await expect(service.cancelMatchingSessions(query as any, admin, cancel)).rejects.toBeInstanceOf(BadRequestException);
    expect(find).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('reports partial progress if a runtime batch fails', async () => {
    const { service } = fixture();
    const cancel = jest.fn().mockResolvedValueOnce({ cancelled: 200 }).mockRejectedValueOnce(new Error('unavailable'));
    await expect(service.cancelMatchingSessions({ filters: filter }, admin, cancel)).rejects.toThrow('200 sessions were cancelled');
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('does not call runtime when no sessions match', async () => {
    const { service } = fixture();
    const cancel = jest.fn();
    expect(await service.cancelMatchingSessions({ filters: { id: { $eq: -1 } } }, admin, cancel))
      .toEqual({ requested: 0, cancelled: 0, skipped: 0 });
    expect(cancel).not.toHaveBeenCalled();
  });

  it('requires admin permission for preview and execution', async () => {
    const service: any = { previewMatchingCancellation: jest.fn(), cancelMatchingSessions: jest.fn() };
    const controller = new AgentSessionController(service, {} as any);
    expect(() => controller.previewMatchingCancellation({ filters: filter }, { roles: [] } as any)).toThrow(ForbiddenException);
    expect(() => controller.cancelMatching({ filters: filter }, 'Bearer test', { roles: [] } as any)).toThrow(ForbiddenException);
    expect(service.previewMatchingCancellation).not.toHaveBeenCalled();
    expect(service.cancelMatchingSessions).not.toHaveBeenCalled();
  });
});
