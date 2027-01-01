import { CommonEntity } from 'src/entities/common.entity';
import { Entity, Index, JoinColumn, ManyToOne, Column, OneToMany } from 'typeorm';
import { AgentSession } from './agent-session.entity';
import { AgentRegistry } from './agent-registry.entity';
import { AgentHumanRequest } from './agent-human-request.entity';
import { getColumnType, getCurrentTimestampDefault } from 'src/helpers/typeorm-db-helper';

@Entity('ss_agent_job')
@Index(['agent', 'status', 'queuedAt'])
@Index('ix_ss_agent_job_agent_idempotency', ['agent', 'idempotencyKey'])
@Index('ix_ss_agent_job_agent_status_lease_expiry', ['agent', 'status', 'leaseExpiresAt'])
@Index('ix_ss_agent_job_session_deleted_id', ['session', 'deletedAt', 'id'])
export class AgentJob extends CommonEntity {
    @ManyToOne(() => AgentSession, { onDelete: "SET NULL", nullable: true })
    @JoinColumn()
    session: AgentSession;

    @ManyToOne(() => AgentRegistry, { onDelete: "SET NULL", nullable: true })
    @JoinColumn()
    agent: AgentRegistry;

    @Column({ type: "varchar", default: "start" })
    kind: string = "start";

    @Column({ nullable: true, ...getColumnType('longText') })
    input: string;

    @Column({ type: "text" })
    callerSnapshot: string;

    @Column({ type: "varchar", default: "queued" })
    status: string = "queued";

    @Column({ type: "varchar", nullable: true })
    leaseToken: string;

    @Column({ ...getColumnType('datetimeWithTimezone'), nullable: true })
    leaseExpiresAt: Date;

    @Column({ type: "integer", default: 0 })
    attempts: number = 0;

    @Column({ nullable: true })
    idempotencyKey: string;

    // Optional reference supplied by the host application to tag this record.
    @Column({ type: "varchar", nullable: true })
    hostRefId: string | null;

    @Column({ type: "text", nullable: true })
    webhookUrl: string;

    @Column({ type: "text", nullable: true })
    webhookSecret: string;

    @Column({ type: "integer", nullable: true })
    timeoutSeconds: number;

    @Column({ type: "integer", nullable: true })
    maxSteps: number;

    @Column({ nullable: true, ...getColumnType('longText') })
    result: string;

    @Column({ type: "text", nullable: true })
    error: string;

    @Column({ ...getColumnType('datetimeWithTimezone'), default: () => getCurrentTimestampDefault() })
    queuedAt: Date = new Date();

    @Column({ ...getColumnType('datetimeWithTimezone'), nullable: true })
    dispatchedAt: Date | null;

    @Column({ ...getColumnType('datetimeWithTimezone'), nullable: true })
    startedAt: Date;

    @Column({ ...getColumnType('datetimeWithTimezone'), nullable: true })
    finishedAt: Date;

    @OneToMany(() => AgentHumanRequest, agentHumanRequest => agentHumanRequest.job, { cascade: true })
    agentHumanRequests: AgentHumanRequest[];
}
