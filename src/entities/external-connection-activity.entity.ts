import { Column, Entity, Index } from 'typeorm';
import { CommonEntity } from './common.entity';
import { getColumnType } from '../helpers/typeorm-db-helper';

@Entity('ss_external_connection_activity')
@Index(['connectionId', 'startedAt'])
@Index(['actorUserId', 'startedAt'])
export class ExternalConnectionActivity extends CommonEntity {
    @Index({ unique: true }) @Column({ length: 36 }) executionId: string;
    @Column({ type: 'integer', nullable: true }) connectionId: number | null;
    @Column({ type: 'integer', nullable: true }) providerId: number | null;
    @Column({ nullable: true, length: 80 }) connectionSlug: string | null;
    @Column({ nullable: true, length: 80 }) providerSlug: string | null;
    @Column({ type: 'integer', nullable: true }) actorUserId: number | null;
    @Column({ type: 'integer', nullable: true }) apiKeyId: number | null;
    @Column({ length: 32 }) source: string;
    /** The caller's own agent chat, when the call named one. The caller sends it, so it is a link and not proof. */
    @Column({ type: 'varchar', nullable: true, length: 128 }) agentSessionId: string | null;
    @Column({ type: 'integer', nullable: true }) agentId: number | null;
    @Column({ nullable: true, length: 128 }) correlationId: string | null;
    @Column({ length: 32 }) eventType: string;
    @Column({ nullable: true, length: 80 }) api: string | null;
    @Column({ nullable: true, length: 128 }) operation: string | null;
    @Column({ nullable: true, length: 10 }) httpMethod: string | null;
    @Column({ nullable: true, length: 255 }) requestPath: string | null;
    @Column({ length: 32 }) status: string;
    @Column({ type: 'integer', nullable: true }) httpStatus: number | null;
    @Column({ ...getColumnType('datetimeWithTimezone') }) startedAt: Date;
    @Column({ ...getColumnType('datetimeWithTimezone'), nullable: true }) completedAt: Date | null;
    @Column({ type: 'integer', nullable: true }) durationMs: number | null;
    @Column({ ...getColumnType('boolean'), default: false }) tokenRefreshed: boolean;
    @Column({ type: 'integer', default: 0 }) retryCount: number;
    @Column({ type: 'integer', nullable: true }) requestSizeBytes: number | null;
    @Column({ type: 'integer', nullable: true }) responseSizeBytes: number | null;
    @Column({ nullable: true, length: 80 }) errorCode: string | null;
    @Column({ nullable: true, length: 255 }) errorMessage: string | null;
}
