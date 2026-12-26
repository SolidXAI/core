import { MigrationInterface, QueryRunner, Table, TableForeignKey, TableIndex } from 'typeorm';
import { ExternalConnectionProvider } from '../entities/external-connection-provider.entity';
import { ExternalConnection } from '../entities/external-connection.entity';
import { ExternalConnectionCredential } from '../entities/external-connection-credential.entity';
import { ExternalConnectionState } from '../entities/external-connection-state.entity';

/** Register with the consuming default datasource if synchronize is disabled. */
export class CreateExternalConnections1798329600000 implements MigrationInterface {
    private targets = [ExternalConnectionProvider, ExternalConnection, ExternalConnectionCredential, ExternalConnectionState];
    async up(queryRunner: QueryRunner): Promise<void> {
        for (const target of this.targets) {
            const metadata = queryRunner.connection.getMetadata(target);
            if (await queryRunner.hasTable(metadata.tablePath)) continue;
            const driver = queryRunner.connection.driver;
            const table = Table.create(metadata, driver);
            table.foreignKeys = metadata.foreignKeys.map(fk => TableForeignKey.create(fk, driver));
            table.indices = metadata.indices.map(index => TableIndex.create(index));
            await queryRunner.createTable(table, true, true, true);
        }
    }
    async down(queryRunner: QueryRunner): Promise<void> {
        for (const target of [...this.targets].reverse()) {
            const metadata = queryRunner.connection.getMetadata(target);
            if (await queryRunner.hasTable(metadata.tablePath)) await queryRunner.dropTable(metadata.tablePath);
        }
    }
}
