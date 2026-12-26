import { Exclude } from 'class-transformer';
import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { ExternalConnection } from './external-connection.entity';
import { getColumnType } from '../helpers/typeorm-db-helper';

/** Internal, bounded to one outstanding transaction per connection, not a user-facing model. */
@Entity('ss_external_connection_state')
@Exclude()
export class ExternalConnectionState {
    @PrimaryColumn({ name: 'connection_id', type: 'integer' }) connectionId: number;
    @ManyToOne(() => ExternalConnection, { nullable: false, onDelete: 'CASCADE' })
    @JoinColumn({ name: 'connection_id' }) connection: ExternalConnection;
    @Index({ unique: true }) @Column({ length: 64 }) stateHash: string;
    @Column({ length: 64 }) browserHash: string;
    @Column({ ...getColumnType('longText'), select: false }) @Exclude() verifier: string;
    @Column({ type: 'integer' }) userId: number;
    @Column({ length: 2048 }) redirectUri: string;
    @Column({ ...getColumnType('datetimeWithTimezone') }) expiresAt: Date;
}
