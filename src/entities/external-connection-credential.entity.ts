import { Exclude } from 'class-transformer';
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { CommonEntity } from './common.entity';
import { ExternalConnection } from './external-connection.entity';
import { getColumnType } from '../helpers/typeorm-db-helper';

@Entity('ss_external_connection_credential')
@Exclude()
export class ExternalConnectionCredential extends CommonEntity {
    @Index({ unique: true }) @Column({ name: 'connection_id', type: 'integer' }) connectionId: number;
    @ManyToOne(() => ExternalConnection, { nullable: false, onDelete: 'CASCADE' })
    @JoinColumn({ name: 'connection_id' }) connection: ExternalConnection;
    @Column({ ...getColumnType('longText'), select: false }) @Exclude() accessToken: string;
    @Column({ ...getColumnType('longText'), select: false, nullable: true }) @Exclude() refreshToken: string | null;
    @Column() tokenType: string;
    @Column({ ...getColumnType('datetimeWithTimezone'), nullable: true }) expiresAt: Date | null;
}
