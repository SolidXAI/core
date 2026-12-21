import { CommonEntity } from 'src/entities/common.entity';
import { User } from 'src/entities/user.entity';
import { Entity, Column, Index, JoinColumn, ManyToOne, OneToMany } from 'typeorm';
import { AgentRegistry } from './agent-registry.entity';
import { AgentProcess } from './agent-process.entity';
import { AgentJob } from './agent-job.entity';
import { AgentEvent } from './agent-event.entity';
import { AgentSessionCheckpoint } from './agent-session-checkpoint.entity';
import { AgentHumanRequest } from './agent-human-request.entity';
import { AgentBrowserSession } from './agent-browser-session.entity';
import { AgentContextArchive } from './agent-context-archive.entity';
import { getColumnType, getCurrentTimestampDefault } from 'src/helpers/typeorm-db-helper';

@Entity('ss_agent_session')
@Index(['user', 'trigger', 'lastActiveAt'])
@Index('ix_ss_agent_session_agent_status_last_active', ['agent', 'status', 'lastActiveAt'])
export class AgentSession extends CommonEntity {
    @Index({ unique: true })
    @Column({ type: "varchar", nullable: true })
    sessionId: string;

    @ManyToOne(() => AgentRegistry, { onDelete: "SET NULL", nullable: true })
    @JoinColumn()
    agent: AgentRegistry;

    // The most recent process that hosted this session; it remains linked after shutdown.
    @Index()
    @ManyToOne(() => AgentProcess, { onDelete: "SET NULL", nullable: true })
    @JoinColumn()
    process: AgentProcess;

    // The entry point that created the session. A later job or review does not change it.
    @Column({ type: "varchar" })
    trigger: string;

    // Historical provenance. Retain retired runtime values and unknown legacy rows; never relabel them.
    @Column({ type: "varchar", nullable: true })
    runtime: "solidx" | "agentHub" | null;

    @ManyToOne(() => User, { onDelete: "RESTRICT", nullable: false })
    @JoinColumn()
    user: User;

    @Column({ type: "varchar", default: "queued" })
    status: string = "queued";

    @Column({ type: "text", default: "{}" })
    inputs: string = "{}";

    @Column({ type: "integer" })
    configVersion: number;

    @Column({ type: "integer", default: 0 })
    turnCount: number = 0;

    @Column({ type: "integer", default: 0 })
    totalSteps: number = 0;

    @Column({ type: "integer", default: 0 })
    totalInputTokens: number = 0;

    @Column({ type: "integer", default: 0 })
    totalOutputTokens: number = 0;

    @Column({ type: "decimal" })
    totalCost: number = 0;

    @Column({ type: "text", nullable: true })
    error: string | null;

    @Column({ ...getColumnType('datetimeWithTimezone'), default: () => getCurrentTimestampDefault() })
    startedAt: Date = new Date();

    @Column({ ...getColumnType('datetimeWithTimezone'), default: () => getCurrentTimestampDefault() })
    lastActiveAt: Date = new Date();

    @Column({ ...getColumnType('datetimeWithTimezone'), nullable: true })
    endedAt: Date;

    @Column({ type: "varchar", nullable: true })
    reasoningModelKey: string;

    @Column({ type: "varchar", nullable: true })
    fastModelKey: string;

    // Optional reference supplied by the host application to tag this record.
    @Column({ type: "varchar", nullable: true })
    hostRefId: string | null;

    @OneToMany(() => AgentJob, agentJob => agentJob.session, { cascade: true })
    agentJobs: AgentJob[];

    @OneToMany(() => AgentEvent, agentEvent => agentEvent.session, { cascade: true })
    agentEvents: AgentEvent[];

    @OneToMany(() => AgentSessionCheckpoint, agentSessionCheckpoint => agentSessionCheckpoint.session, { cascade: true })
    agentSessionCheckpoints: AgentSessionCheckpoint[];

    @OneToMany(() => AgentHumanRequest, agentHumanRequest => agentHumanRequest.session, { cascade: true })
    agentHumanRequests: AgentHumanRequest[];

    @OneToMany(() => AgentBrowserSession, agentBrowserSession => agentBrowserSession.session, { cascade: true })
    agentBrowserSessions: AgentBrowserSession[];

    @OneToMany(() => AgentContextArchive, agentContextArchive => agentContextArchive.session, { cascade: true })
    agentContextArchives: AgentContextArchive[];

}
