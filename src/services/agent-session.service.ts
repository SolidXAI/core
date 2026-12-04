import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ModuleRef  } from "@nestjs/core";
import { EntityManager, In } from 'typeorm';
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

  async previewOldData(agentId: number, olderThanDays: number | null) {
    const agent = await this.entityManager.getRepository(AgentRegistry).findOne({ where: { id: agentId } });
    if (!agent) throw new NotFoundException('Agent not found.');
    const candidates = await this.oldDataCandidates(this.entityManager, agentId, olderThanDays);
    return { eligibleSessions: candidates.sessionIds.length, eligibleProcesses: candidates.deletableProcessIds.length,
      skippedPendingRequests: candidates.skippedPendingRequests, skippedActiveBrowserLeases: candidates.skippedActiveBrowserLeases,
      sessionStatuses: ['completed', 'failed', 'cancelled', 'expired'], processStatuses: ['stopped', 'dead', 'failed'] };
  }

  async deleteOldData(agentId: number, olderThanDays: number | null) {
    return this.entityManager.transaction(async (manager) => {
      const agent = await manager.getRepository(AgentRegistry).findOne({ where: { id: agentId } });
      if (!agent) throw new NotFoundException('Agent not found.');
      const candidates = await this.oldDataCandidates(manager, agentId, olderThanDays);
      const { sessionIds, deletableProcessIds } = candidates;
      if (sessionIds.length) {
        const bySession = { session: { id: In(sessionIds) } } as any;
        await manager.getRepository(AgentEvent).delete(bySession);
        await manager.getRepository(AgentSessionCheckpoint).delete(bySession);
        await manager.getRepository(AgentHumanRequest).delete(bySession);
        await manager.getRepository(AgentJob).delete(bySession);
        await manager.getRepository(AgentBrowserSession).delete(bySession);
        await manager.getRepository(AgentContextArchive).delete(bySession);
        await manager.getRepository(AgentSession).delete({ id: In(sessionIds) });
      }
      if (deletableProcessIds.length) {
        await manager.getRepository(AgentProcess).delete({ id: In(deletableProcessIds) });
      }
      return { deletedSessions: sessionIds.length, deletedProcesses: deletableProcessIds.length };
    });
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
