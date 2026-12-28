import { Exclude } from 'class-transformer';
import { Column, Entity, Index } from 'typeorm';
import { CommonEntity } from './common.entity';
import { getColumnType } from '../helpers/typeorm-db-helper';

@Entity('ss_external_connection_provider')
@Exclude()
export class ExternalConnectionProvider extends CommonEntity {
    @Column() name: string;
    @Index({ unique: true }) @Column({ length: 80 }) slug: string;
    @Index() @Column() code: string;
    @Column({ ...getColumnType('longText'), nullable: true }) description: string | null;
    @Column({ default: 'oauth2_authorization_code' }) authenticationType: string;
    @Column() clientId: string;
    @Column({ ...getColumnType('longText'), select: false }) @Exclude() clientSecret: string;
    @Column({ length: 2048 }) authorizationUrl: string;
    @Column({ length: 2048 }) tokenUrl: string;
    @Column({ length: 2048, nullable: true }) revocationUrl: string | null;
    @Column({ length: 2048 }) profileUrl: string;
    @Column({ length: 2048 }) baseUrl: string;
    @Column({ ...getColumnType('longText') }) scopes: string;
    @Column({ ...getColumnType('boolean'), default: true }) isActive: boolean;
}
