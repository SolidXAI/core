import { Exclude } from 'class-transformer';
import { Column, Entity, Index } from 'typeorm';
import { CommonEntity } from './common.entity';
import { getColumnType } from '../helpers/typeorm-db-helper';
import { authenticationTypesTransformer, ExternalAuthenticationType } from '../adapters/external-authentication/authentication-types';

@Entity('ss_external_connection_provider')
@Exclude()
export class ExternalConnectionProvider extends CommonEntity {
    @Column() name: string;
    @Index({ unique: true }) @Column({ length: 80 }) slug: string;
    @Index() @Column() code: string;
    @Column({ ...getColumnType('longText'), nullable: true }) description: string | null;
    /** Methods connections may use. Stored as a JSON array. */
    @Column({ type: 'varchar', length: 255, default: '["oauth2_authorization_code"]', transformer: authenticationTypesTransformer }) authenticationTypes: ExternalAuthenticationType[];
    /** @deprecated Replaced by authenticationTypes and no longer read. Kept for one release. */
    @Column({ default: 'oauth2_authorization_code' }) authenticationType: string;
    // The OAuth client below is empty when the provider allows only API keys.
    @Column({ nullable: true }) clientId: string;
    @Column({ ...getColumnType('longText'), nullable: true, select: false }) @Exclude() clientSecret: string;
    @Column({ length: 2048, nullable: true }) authorizationUrl: string;
    @Column({ length: 2048, nullable: true }) tokenUrl: string;
    @Column({ length: 2048, nullable: true }) revocationUrl: string | null;
    @Column({ length: 2048, nullable: true }) profileUrl: string;
    @Column({ length: 2048 }) baseUrl: string;
    @Column({ ...getColumnType('longText'), nullable: true }) scopes: string;
    @Column({ ...getColumnType('boolean'), default: true }) isActive: boolean;
}
