import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';
import { UserApiKey } from '../entities/user-api-key.entity';

/** Register in the consuming application's default TypeORM datasource when synchronize is disabled. */
export class EncryptUserApiKeys1797465600000 implements MigrationInterface {
    async up(queryRunner: QueryRunner): Promise<void> {
        const metadata = queryRunner.connection.getMetadata(UserApiKey);
        for (const property of ['encryptedKey', 'isDefault']) {
            const column = metadata.findColumnWithPropertyName(property)!;
            if (await queryRunner.hasColumn(metadata.tablePath, column.databaseName)) continue;
            await queryRunner.addColumn(metadata.tablePath, new TableColumn({
                name: column.databaseName,
                type: queryRunner.connection.driver.normalizeType(column),
                length: column.length,
                precision: column.precision,
                scale: column.scale,
                isNullable: column.isNullable,
                default: queryRunner.connection.driver.normalizeDefault(column),
            }));
        }
        // Existing hashes cannot be recovered. Leave all legacy keys without a default designation.
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const metadata = queryRunner.connection.getMetadata(UserApiKey);
        for (const property of ['isDefault', 'encryptedKey']) {
            const column = metadata.findColumnWithPropertyName(property)!;
            if (await queryRunner.hasColumn(metadata.tablePath, column.databaseName)) {
                await queryRunner.dropColumn(metadata.tablePath, column.databaseName);
            }
        }
    }
}
