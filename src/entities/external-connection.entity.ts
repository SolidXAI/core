import { Exclude } from 'class-transformer';
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { CommonEntity } from './common.entity';
import { ExternalConnectionProvider } from './external-connection-provider.entity';
import { User } from './user.entity';
import { getColumnType } from '../helpers/typeorm-db-helper';
import type { CredentialFields } from '../adapters/external-authentication/interfaces';
import { ExternalAuthenticationType } from '../adapters/external-authentication/authentication-types';

export type ExternalConnectionStatus = 'pending' | 'connected' | 'expired' | 'revoked' | 'error';
@Entity('ss_external_connection')
@Exclude()
export class ExternalConnection extends CommonEntity {
    @Column() name: string;
    @Index({ unique: true }) @Column({ length: 80 }) slug: string;
    @Index() @Column({ name: 'provider_id', type: 'integer' }) providerId: number;
    @ManyToOne(() => ExternalConnectionProvider, { nullable: false, onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'provider_id' }) provider: ExternalConnectionProvider;
    /** Fixed at creation: changing it would silently change whose access the connection uses. */
    @Column({ type: 'varchar', length: 255, default: 'oauth2_authorization_code' }) authenticationType: ExternalAuthenticationType;
    /** What the provider needs next to the key, such as a site and email. Declared by its definition; never a secret. */
    @Column({ type: 'simple-json', nullable: true, ...getColumnType('simpleJsonLargeText') }) credentialFields: CredentialFields | null;
    @Column({ default: 'personal' }) ownershipType: 'personal' | 'shared';
    @Index() @Column({ name: 'user_id', type: 'integer', nullable: true }) userId: number | null;
    @ManyToOne(() => User, { nullable: true, onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'user_id' }) user: User;
    @Column({ default: 'pending' }) status: ExternalConnectionStatus;
    @Column({ ...getColumnType('longText'), nullable: true }) grantedScopes: string | null;
    @Column({ nullable: true }) externalAccountId: string | null;
    @Column({ nullable: true }) externalAccountName: string | null;
    @Column({ ...getColumnType('datetime'), nullable: true }) lastConnectedAt: Date | null;
    @Column({ ...getColumnType('longText'), nullable: true }) lastError: string | null;
}
