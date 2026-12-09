import { BadRequestException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ModuleRef  } from "@nestjs/core";
import { Brackets, EntityManager } from 'typeorm';
import { CRUDService } from './crud.service';
import { AgentSession } from '../entities/agent-session.entity';
import { AgentSessionRepository } from '../repository/agent-session.repository';
import { AgentEventService } from './agent-event.service';
import { AgentEvent } from '../entities/agent-event.entity';
import { ActiveUserData } from '../interfaces/active-user-data.interface';
import { AgentRegistry } from '../entities/agent-registry.entity';
import { AgentProcess } from '../entities/agent-process.entity';
import { AgentHumanRequest } from '../entities/agent-human-request.entity';
import { AgentJob } from '../entities/agent-job.entity';
import { AgentBrowserSession } from '../entities/agent-browser-session.entity';
import { AgentContextArchive } from '../entities/agent-context-archive.entity';
import { AgentSessionCheckpoint } from '../entities/agent-session-checkpoint.entity';
import { ShowSoftDeleted } from '../enums/show-soft-deleted.enum';

const cancellableStatuses = new Set(['queued', 'active', 'running', 'awaiting_input', 'awaiting_approval']);
export type SessionCancellationQuery = { filters?: unknown; locale?: string; showSoftDeleted?: ShowSoftDeleted };

@Injectable()
export class AgentSessionService extends CRUDService<AgentSession>{
  constructor(
    @InjectEntityManager("default")
    readonly entityManager: EntityManager,
    readonly repo: AgentSessionRepository,
    readonly moduleRef: ModuleRef,
    private readonly agentEventService: AgentEventService,
      
 ) {
   super(entityManager, repo, 'agentSession', 'agent-hub', moduleRef);
 }

  async getCancellableAgentHubSessionIds(ids: number[]): Promise<string[]> {
    if (!ids.length) return [];
    const sessions = await this.entityManager.getRepository(AgentSession).createQueryBuilder('session')
      .select('session.sessionId', 'sessionId')
      .where('session.id IN (:...ids)', { ids })
      .andWhere('session.status IN (:...statuses)', { statuses: ['queued', 'active', 'running', 'awaiting_input', 'awaiting_approval'] })
      .andWhere('session.runtime = :runtime', { runtime: 'agentHub' })
      .andWhere('session.deletedAt IS NULL')
      .andWhere('session.sessionId IS NOT NULL')
      .getRawMany();
    return sessions.map((session) => String(session.sessionId));
  }

  private matchingCancellationQuery(input: SessionCancellationQuery) {
    const meaningful = (value: unknown, depth = 0): boolean => {
      if (depth > 32) throw new BadRequestException('Filters are too deeply nested.');
      if (value == null) return false;
      if (typeof value === 'string') return value.trim().length > 0;
      if (typeof value === 'number' || typeof value === 'boolean') return true;
      if (Array.isArray(value)) return value.some((item) => meaningful(item, depth + 1));
      if (typeof value !== 'object') return false;
      return Object.entries(value).some(([key, item]) =>
        key !== 'matchMode' && key !== 'operator' && meaningful(item, depth + 1));
    };
    if (!input || !input.filters || typeof input.filters !== 'object' ||
        JSON.stringify(input.filters).length > 100000 || !meaningful(input.filters)) {
      throw new BadRequestException('Apply at least one list filter before cancelling all matching sessions.');
    }
    if (input.showSoftDeleted !== undefined && !Object.values(ShowSoftDeleted).includes(input.showSoftDeleted)) {
      throw new BadRequestException('Invalid archived session filter.');
    }
    if (input.locale !== undefined && (typeof input.locale !== 'string' || input.locale.length > 64)) {
      throw new BadRequestException('Invalid list locale.');
    }
    // Accept only the list scope. Client pagination, sort and field selection must not limit this operation.
    return { filters: input.filters, locale: input.locale, showSoftDeleted: input.showSoftDeleted };
  }

  private async *matchingCancellationPages(input: SessionCancellationQuery, activeUser: ActiveUserData) {
    const query = this.matchingCancellationQuery(input);
    const context = { activeUser };
    const last = await this.find({ ...query, limit: 1, offset: 0, sort: ['id:desc'], fields: ['id'] } as any, context);
    const upperId = Number(last?.records?.[0]?.id ?? 0);
    let afterId = 0;
    while (afterId < upperId) {
      // Offset pagination would skip rows when cancellation changes a filtered status.
      const page = await this.find({
        ...query, filters: { $and: [query.filters, { id: { $gt: afterId } }, { id: { $lte: upperId } }] },
        limit: 200, offset: 0, sort: ['id:asc'], fields: ['id', 'sessionId', 'status', 'runtime', 'deletedAt'],
      } as any, context);
      const records: AgentSession[] = page?.records ?? [];
      if (!records.length) break;
      const nextId = Number(records[records.length - 1].id);
      if (!Number.isSafeInteger(nextId) || nextId <= afterId) throw new BadRequestException('Invalid session page cursor.');
      afterId = nextId;
      yield records;
    }
  }

  private canCancelSession(session: AgentSession) {
    return session.runtime === 'agentHub' && !session.deletedAt && !!session.sessionId && cancellableStatuses.has(session.status);
  }

  async previewMatchingCancellation(input: SessionCancellationQuery, activeUser: ActiveUserData) {
    const result = { requested: 0, eligible: 0, skipped: 0, eligibleStatuses: {} as Record<string, number>, keptStatuses: {} as Record<string, number> };
    for await (const records of this.matchingCancellationPages(input, activeUser)) {
      for (const session of records) {
        result.requested++;
        const eligible = this.canCancelSession(session);
        if (eligible) result.eligible++; else result.skipped++;
        const counts = eligible ? result.eligibleStatuses : result.keptStatuses;
        const status = session.status || 'unknown';
        counts[status] = (counts[status] ?? 0) + 1;
      }
    }
    return result;
  }

  async cancelMatchingSessions(input: SessionCancellationQuery, activeUser: ActiveUserData,
    cancelBatch: (sessionIds: string[]) => Promise<{ cancelled: number }>) {
    const result = { requested: 0, cancelled: 0, skipped: 0 };
    for await (const records of this.matchingCancellationPages(input, activeUser)) {
      result.requested += records.length;
      const ids = records.filter((session) => this.canCancelSession(session)).map((session) => session.sessionId);
      if (ids.length) {
        try {
          const batch = await cancelBatch(ids);
          result.cancelled += batch.cancelled;
        } catch {
          throw new ServiceUnavailableException(`Cancellation stopped after ${result.cancelled} sessions were cancelled. Refresh the list before trying again.`);
        }
      }
    }
    result.skipped = result.requested - result.cancelled;
    return result;
  }

  private async oldDataCandidates(entityManager: EntityManager, agentId: number, olderThanDays: number | null) {
    if (olderThanDays !== null && (!Number.isInteger(olderThanDays) || olderThanDays < 1)) {
      throw new BadRequestException('olderThanDays must be a whole number greater than zero.');
    }
    const cutoff = olderThanDays === null ? null : new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
    const sessions = entityManager.getRepository(AgentSession).createQueryBuilder('session')
      .innerJoin('session.agent', 'agent')
      .leftJoin('session.agentHumanRequests', 'pendingRequest', 'pendingRequest.status = :pendingStatus', { pendingStatus: 'pending' })
      .leftJoin('session.agentBrowserSessions', 'activeBrowser', 'activeBrowser.status <> :releasedStatus', { releasedStatus: 'released' })
      .where('agent.id = :agentId', { agentId })
      .andWhere('session.status IN (:...sessionStatuses)', { sessionStatuses: ['completed', 'failed', 'cancelled', 'expired'] })
      .andWhere('session.deletedAt IS NULL');
    if (cutoff) sessions.andWhere('session.lastActiveAt < :cutoff', { cutoff });

    const sessionIds = (await sessions.clone().andWhere('pendingRequest.id IS NULL').andWhere('activeBrowser.id IS NULL')
      .select('session.id', 'id').distinct(true).getRawMany()).map((row) => Number(row.id));
    const skippedPendingRequests = await sessions.clone().andWhere('pendingRequest.id IS NOT NULL').select('session.id').distinct(true).getCount();
    const skippedActiveBrowserLeases = await sessions.clone().andWhere('pendingRequest.id IS NULL').andWhere('activeBrowser.id IS NOT NULL')
      .select('session.id').distinct(true).getCount();

    const processes = entityManager.getRepository(AgentProcess).createQueryBuilder('process')
      .innerJoin('process.agent', 'agent')
      .where('agent.id = :agentId', { agentId })
      .andWhere('process.status IN (:...processStatuses)', { processStatuses: ['stopped', 'dead', 'failed'] })
      .andWhere('process.openSessions = 0')
      .andWhere('process.runningTurns = 0');
    if (cutoff) processes.andWhere('COALESCE(process.stoppedAt, process.heartbeatAt, process.startedAt) < :cutoff', { cutoff });
    const candidateProcesses = await processes.select('process.id', 'id').getRawMany();
    const processIds = candidateProcesses.map((row) => Number(row.id));
    let referencedProcessIds: number[] = [];
    if (processIds.length) {
      const references = entityManager.getRepository(AgentSession).createQueryBuilder('session')
        .innerJoin('session.process', 'process')
        .select('process.id', 'processId')
        .where('process.id IN (:...processIds)', { processIds });
      if (sessionIds.length) references.andWhere('session.id NOT IN (:...sessionIds)', { sessionIds });
      referencedProcessIds = (await references.distinct(true).getRawMany()).map((row) => Number(row.processId));
    }
    const deletableProcessIds = processIds.filter((processId) => !referencedProcessIds.includes(processId));
    return { sessionIds, deletableProcessIds, skippedPendingRequests, skippedActiveBrowserLeases };
  }

  /** Rows whose owning agent/session/job was removed or detached. These are global to the
   * registry because an orphan, by definition, has no agent to scope it to. */
  private async relatedRecordCounts(manager: EntityManager, sessionIds: number[]) {
    if (!sessionIds.length) return { events: 0, checkpoints: 0, jobs: 0, humanRequests: 0, contextArchives: 0, browserSessions: 0 };
    const countBySession = (entity: any, alias: string) => manager.getRepository(entity).createQueryBuilder(alias).withDeleted()
      .where(`${alias}.session_id IN (:...sessionIds)`, { sessionIds }).getCount();
    const [events, checkpoints, jobs, humanRequests, contextArchives, browserSessions] = await Promise.all([
      countBySession(AgentEvent, 'row'), countBySession(AgentSessionCheckpoint, 'row'), countBySession(AgentJob, 'row'),
      countBySession(AgentHumanRequest, 'row'), countBySession(AgentContextArchive, 'row'), countBySession(AgentBrowserSession, 'row'),
    ]);
    return { events, checkpoints, jobs, humanRequests, contextArchives, browserSessions };
  }

  private async deleteRowsInBatches(manager: EntityManager, entity: any, addConditions: (query: any) => void, batchSize = 500) {
    const repository = manager.getRepository(entity);
    let afterId = 0;
    let deleted = 0;
    while (true) {
      const query = repository.createQueryBuilder('row').withDeleted()
        .select('row.id', 'id').where('row.id > :afterId', { afterId });
      addConditions(query);
      const ids = (await query.orderBy('row.id', 'ASC').take(batchSize).getRawMany()).map((row) => Number(row.id));
      if (!ids.length) return deleted;
      const result = await repository.createQueryBuilder().delete().where('id IN (:...ids)', { ids }).execute();
      deleted += result.affected ?? ids.length;
      afterId = ids[ids.length - 1];
    }
  }

  private async orphanDataCandidates(manager: EntityManager, olderThanDays: number | null, linkedSessionIds: number[] = []) {
    const cutoff = olderThanDays === null ? null : new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
    const sessionQuery = manager.getRepository(AgentSession).createQueryBuilder('session')
      .leftJoin('session.agentHumanRequests', 'pendingRequest', 'pendingRequest.status = :pendingStatus', { pendingStatus: 'pending' })
      .leftJoin('session.agentBrowserSessions', 'activeBrowser', 'activeBrowser.status <> :releasedStatus', { releasedStatus: 'released' })
      .where('session.agent_id IS NULL').andWhere('session.status IN (:...sessionStatuses)', { sessionStatuses: ['completed', 'failed', 'cancelled', 'expired'] })
      .andWhere('pendingRequest.id IS NULL').andWhere('activeBrowser.id IS NULL');
    if (cutoff) sessionQuery.andWhere('session.last_active_at < :cutoff', { cutoff });
    const orphanSessionIds = (await sessionQuery.select('session.id', 'id').distinct(true).getRawMany()).map((row) => Number(row.id));

    const processQuery = manager.getRepository(AgentProcess).createQueryBuilder('process')
      .where('process.agent_id IS NULL').andWhere('process.status IN (:...processStatuses)', { processStatuses: ['stopped', 'dead', 'failed'] })
      .andWhere('process.open_sessions = 0').andWhere('process.running_turns = 0');
    if (cutoff) processQuery.andWhere('COALESCE(process.stopped_at, process.heartbeat_at, process.started_at) < :cutoff', { cutoff });
    const candidateOrphanProcessIds = (await processQuery.select('process.id', 'id').getRawMany()).map((row) => Number(row.id));
    let referencedProcessIds: number[] = [];
    if (candidateOrphanProcessIds.length) {
      const targetSessionIds = [...new Set([...linkedSessionIds, ...orphanSessionIds])];
      const references = manager.getRepository(AgentSession).createQueryBuilder('session')
        .innerJoin('session.process', 'process').select('process.id', 'processId')
        .where('process.id IN (:...processIds)', { processIds: candidateOrphanProcessIds });
      if (targetSessionIds.length) references.andWhere('session.id NOT IN (:...targetSessionIds)', { targetSessionIds });
      referencedProcessIds = (await references.distinct(true).getRawMany()).map((row) => Number(row.processId));
    }
    const orphanProcessIds = candidateOrphanProcessIds.filter((id) => !referencedProcessIds.includes(id));

    const countDetached = async (entity: any, alias: string) => {
      const query = manager.getRepository(entity).createQueryBuilder(alias).withDeleted().where(`${alias}.session_id IS NULL`);
      if (cutoff) query.andWhere(`${alias}.created_at < :cutoff`, { cutoff });
      const detachedCount = await query.getCount();
      if (!orphanSessionIds.length) return detachedCount;
      return detachedCount + await manager.getRepository(entity).createQueryBuilder(alias).withDeleted()
        .where(`${alias}.session_id IN (:...orphanSessionIds)`, { orphanSessionIds }).getCount();
    };
    const children = {
      events: await countDetached(AgentEvent, 'row'),
      checkpoints: await countDetached(AgentSessionCheckpoint, 'row'),
      jobs: await (async () => {
        const query = manager.getRepository(AgentJob).createQueryBuilder('row').withDeleted().where('(row.session_id IS NULL AND row.agent_id IS NULL)');
        if (cutoff) query.andWhere('row.created_at < :cutoff', { cutoff });
        const detachedCount = await query.getCount();
        if (!orphanSessionIds.length) return detachedCount;
        return detachedCount + await manager.getRepository(AgentJob).createQueryBuilder('row').withDeleted()
          .where('row.session_id IN (:...orphanSessionIds)', { orphanSessionIds }).getCount();
      })(),
      humanRequests: await countDetached(AgentHumanRequest, 'row'),
      contextArchives: await countDetached(AgentContextArchive, 'row'),
      browserSessions: await countDetached(AgentBrowserSession, 'row'),
    };
    // Jobs can survive without a session while retaining an agent; those aren't orphans.
    return { sessionIds: orphanSessionIds, processIds: orphanProcessIds, children };
  }

  async previewOldData(agentId: number, olderThanDays: number | null) {
    const agent = await this.entityManager.getRepository(AgentRegistry).findOne({ where: { id: agentId } });
    if (!agent) throw new NotFoundException('Agent not found.');
    const candidates = await this.oldDataCandidates(this.entityManager, agentId, olderThanDays);
    const orphans = await this.orphanDataCandidates(this.entityManager, olderThanDays, candidates.sessionIds);
    const linkedRecords = await this.relatedRecordCounts(this.entityManager, candidates.sessionIds);
    return { eligibleSessions: candidates.sessionIds.length, eligibleProcesses: candidates.deletableProcessIds.length,
      skippedPendingRequests: candidates.skippedPendingRequests, skippedActiveBrowserLeases: candidates.skippedActiveBrowserLeases,
      linkedRecords: { sessions: candidates.sessionIds.length, processes: candidates.deletableProcessIds.length, ...linkedRecords },
      orphanRecords: { sessions: orphans.sessionIds.length, processes: orphans.processIds.length, ...orphans.children },
      sessionStatuses: ['completed', 'failed', 'cancelled', 'expired'], processStatuses: ['stopped', 'dead', 'failed'] };
  }

  async deleteOldData(agentId: number, olderThanDays: number | null) {
    if (olderThanDays !== null && (!Number.isInteger(olderThanDays) || olderThanDays < 1)) {
      throw new BadRequestException('olderThanDays must be a whole number greater than zero.');
    }
    const agent = await this.entityManager.getRepository(AgentRegistry).findOne({ where: { id: agentId } });
    if (!agent) throw new NotFoundException('Agent not found.');

    const cutoff = olderThanDays === null ? null : new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
    const sessionStatuses = ['completed', 'failed', 'cancelled', 'expired'];
    const childEntities = [
      { entity: AgentEvent, key: 'events' },
      { entity: AgentSessionCheckpoint, key: 'checkpoints' },
      { entity: AgentHumanRequest, key: 'humanRequests' },
      { entity: AgentJob, key: 'jobs' },
      { entity: AgentContextArchive, key: 'contextArchives' },
      { entity: AgentBrowserSession, key: 'browserSessions' },
    ];
    const deletedOrphanChildren = {
      events: 0,
      checkpoints: 0,
      jobs: 0,
      humanRequests: 0,
      contextArchives: 0,
      browserSessions: 0,
    };
    let deletedSessions = 0;
    let afterId = 0;

    while (true) {
      const result = await this.entityManager.transaction(async (manager) => {
        const sessionQuery = manager.getRepository(AgentSession).createQueryBuilder('session')
          .leftJoin('session.agentHumanRequests', 'pendingRequest', 'pendingRequest.status = :pendingStatus', { pendingStatus: 'pending' })
          .leftJoin('session.agentBrowserSessions', 'activeBrowser', 'activeBrowser.status <> :releasedStatus', { releasedStatus: 'released' })
          .where('session.id > :afterId', { afterId })
          .andWhere('session.status IN (:...sessionStatuses)', { sessionStatuses })
          .andWhere('session.deletedAt IS NULL')
          .andWhere('pendingRequest.id IS NULL')
          .andWhere('activeBrowser.id IS NULL')
          .andWhere(new Brackets((scope) => scope
            .where('session.agent_id = :agentId', { agentId })
            .orWhere('session.agent_id IS NULL')));
        if (cutoff) sessionQuery.andWhere('session.lastActiveAt < :cutoff', { cutoff });

        const sessionRows = await sessionQuery
          .select('session.id', 'id')
          .addSelect('session.agent_id', 'agentId')
          .distinct(true)
          .orderBy('session.id', 'ASC')
          .take(500)
          .getRawMany();
        if (!sessionRows.length) return null;

        const sessionIds = sessionRows.map((row) => Number(row.id));
        const orphanSessionIds = sessionRows
          .filter((row) => row.agentId === null || row.agentId === undefined)
          .map((row) => Number(row.id));
        const linkedSessionIds = sessionRows
          .filter((row) => row.agentId !== null && row.agentId !== undefined)
          .map((row) => Number(row.id));

        for (const child of childEntities) {
          if (orphanSessionIds.length) {
            deletedOrphanChildren[child.key] += await this.deleteRowsInBatches(
              manager,
              child.entity,
              (query) => query.andWhere('row.session_id IN (:...sessionIds)', { sessionIds: orphanSessionIds }),
            );
          }
          if (linkedSessionIds.length) {
            await this.deleteRowsInBatches(
              manager,
              child.entity,
              (query) => query.andWhere('row.session_id IN (:...sessionIds)', { sessionIds: linkedSessionIds }),
            );
          }
        }

        const deletedResult = await manager.getRepository(AgentSession)
          .createQueryBuilder().delete().where('id IN (:...sessionIds)', { sessionIds }).execute();
        return { sessionIds, deleted: deletedResult.affected ?? sessionIds.length };
      });

      if (!result) break;
      deletedSessions += result.deleted;
      afterId = result.sessionIds[result.sessionIds.length - 1];
    }

    const detachedEntities = [
      { entity: AgentEvent, key: 'events', isJob: false },
      { entity: AgentSessionCheckpoint, key: 'checkpoints', isJob: false },
      { entity: AgentHumanRequest, key: 'humanRequests', isJob: false },
      { entity: AgentJob, key: 'jobs', isJob: true },
      { entity: AgentContextArchive, key: 'contextArchives', isJob: false },
      { entity: AgentBrowserSession, key: 'browserSessions', isJob: false },
    ];
    for (const child of detachedEntities) {
      deletedOrphanChildren[child.key] += await this.entityManager.transaction((manager) =>
        this.deleteRowsInBatches(manager, child.entity, (query) => {
          query.andWhere('row.session_id IS NULL');
          if (child.isJob) query.andWhere('row.agent_id IS NULL');
          if (cutoff) query.andWhere('row.created_at < :cutoff', { cutoff });
        }),
      );
    }

    const processQuery = this.entityManager.getRepository(AgentProcess).createQueryBuilder('process')
      .where(new Brackets((scope) => scope
        .where('process.agent_id = :agentId', { agentId })
        .orWhere('process.agent_id IS NULL')))
      .andWhere('process.status IN (:...processStatuses)', { processStatuses: ['stopped', 'dead', 'failed'] })
      .andWhere('process.open_sessions = 0')
      .andWhere('process.running_turns = 0')
      .andWhere((query) => 'NOT EXISTS (SELECT 1 FROM "ss_agent_session" remaining WHERE remaining.process_id = process.id)');
    if (cutoff) processQuery.andWhere('COALESCE(process.stopped_at, process.heartbeat_at, process.started_at) < :cutoff', { cutoff });
    const processIds = (await processQuery.select('process.id', 'id').getRawMany()).map((row) => Number(row.id));
    let deletedProcesses = 0;
    for (let offset = 0; offset < processIds.length; offset += 500) {
      const ids = processIds.slice(offset, offset + 500);
      const result = await this.entityManager.getRepository(AgentProcess)
        .createQueryBuilder().delete().where('id IN (:...ids)', { ids }).execute();
      deletedProcesses += result.affected ?? ids.length;
    }

    return { deletedSessions, deletedProcesses, deletedOrphanChildren };
  }

  async getMessages(sessionId: number, page: number, pageSize: number, activeUser: ActiveUserData) {
    const session = await this.entityManager.getRepository(AgentSession).findOne({
      where: { id: sessionId },
      relations: { user: true },
    });
    if (!session) throw new NotFoundException(`Agent session ${sessionId} not found`);

    // TODO: replace the Thing7 Agent Admin role with simply Agent Admin...
    const isAdmin = !!activeUser?.roles?.includes('Admin') || !!activeUser?.roles?.includes('Thing7 Agent Admin');
    if (!isAdmin && session.user?.id !== activeUser?.sub) {
      throw new ForbiddenException('You can only view messages from your own conversations');
    }

    const safePage = Math.max(1, Number.isFinite(page) ? Math.floor(page) : 1);
    const safePageSize = Math.min(500, Math.max(1, Number.isFinite(pageSize) ? Math.floor(pageSize) : 50));
    const offset = (safePage - 1) * safePageSize;
    const result = await this.agentEventService.find({
      limit: safePageSize,
      offset,
      sort: ['id:desc'],
      filters: { session: { id: { $eq: sessionId } } },
      fields: ['id', 'createdAt', 'eventType', 'eventData', 'content', 'toolName', 'toolArguments', 'toolOutput', 'turnNumber'],
      populateMedia: ['attachments'],
    } as any);

    const events: AgentEvent[] = Array.isArray(result?.records) ? result.records : [];
    const total = Number(result?.meta?.totalRecords ?? events.length);
    const messages = events.slice().reverse().map((event) => {
      let eventData: Record<string, any> = {};
      if (event.eventData && typeof event.eventData === 'object') {
        eventData = event.eventData as unknown as Record<string, any>;
      } else if (typeof event.eventData === 'string') {
        try {
          const parsed = JSON.parse(event.eventData);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) eventData = parsed;
        } catch {
          // Retain the event's structured columns when eventData is not JSON.
        }
      }
      if (event.content != null && eventData.content == null) eventData.content = event.content;
      if (event.toolName && eventData.tool_name == null) eventData.tool_name = event.toolName;
      if (event.toolArguments && eventData.arguments == null) {
        try { eventData.arguments = JSON.parse(event.toolArguments); }
        catch { eventData.arguments = event.toolArguments; }
      }
      if (event.toolOutput != null && eventData.output == null) eventData.output = event.toolOutput;

      return {
        id: String(event.id),
        event_type: event.eventType,
        event_data: eventData,
        content: event.content ?? '',
        tool_name: event.toolName,
        tool_output: event.toolOutput,
        turn_number: event.turnNumber,
        timestamp: event.createdAt,
        role: event.eventType === 'UserMessage' ? 'user' : 'assistant',
      };
    });

    return {
      messages,
      total,
      page: safePage,
      page_size: safePageSize,
      has_more: offset + events.length < total,
    };
  }
}
