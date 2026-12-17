import { Exclude, Expose } from "class-transformer";
import { CommonEntity } from "src/entities/common.entity";
import { Column, Entity, Index, ManyToOne, VirtualColumn } from "typeorm";
import { getColumnType } from 'src/helpers/typeorm-db-helper';
import { User } from "./user.entity";

@Entity("ss_user_api_key")
@Exclude()
export class UserApiKey extends CommonEntity {

    @Expose()
    @Column()
    name: string;

    // SHA-256 hash of the raw key — never exposed, same treatment as User.password
    @Index({ unique: true })
    @Column()
    hashedKey: string;

    // Recoverable only on the server; legacy hash-only keys remain valid for authentication.
    @Column({ ...getColumnType('longText'), nullable: true, select: false })
    encryptedKey: string | null;

    // Return only encryption availability, without selecting the stored credential.
    @Expose()
    @VirtualColumn({
        type: getColumnType('boolean').type,
        transformer: { to: value => value, from: value => value === true || value === 1 || value === '1' },
        query: alias => {
            // VirtualColumn receives an escaped alias; property paths let TypeORM apply the naming strategy.
            const propertyPath = `${alias.slice(1, -1)}.encryptedKey`;
            return `CASE WHEN ${propertyPath} IS NULL OR ${propertyPath} = '' THEN 1 ELSE 0 END`;
        },
    })
    isLegacy: boolean;

    @Expose()
    @Column({ ...getColumnType('boolean'), default: false })
    isDefault: boolean;

    @Expose()
    @Column()
    maskedKey: string;

    @Expose()
    @Column({ default: true })
    isActive: boolean;

    @Expose()
    @Column({ nullable: true })
    expiresAt: Date;

    @Expose()
    @Column({ nullable: true })
    lastUsedAt: Date;

    @ManyToOne(() => User, user => user.apiKeys)
    user: User;
}
