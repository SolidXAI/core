import { MigrationInterface, QueryRunner } from 'typeorm';
import { ExternalConnectionCredential } from '../entities/external-connection-credential.entity';

/** Existing Google grants remain untouched. New providers may omit refresh tokens or expiry. */
export class OptionalExternalCredentials1798329600001 implements MigrationInterface {
    async up(r: QueryRunner) {
        const metadata = r.connection.getMetadata(ExternalConnectionCredential);
        const table = await r.getTable(metadata.tablePath);
        if (!table) throw new Error('Run CreateExternalConnections first');
        for (const field of ['refreshToken', 'expiresAt']) {
            const name = metadata.findColumnWithPropertyName(field).databaseName;
            const column = table.findColumnByName(name);
            if (column && !column.isNullable) {
                const next = column.clone(); next.isNullable = true;
                await r.changeColumn(table, column, next);
            }
        }
    }
    async down() {
        throw new Error('Cannot safely restore NOT NULL: some providers legitimately omit refresh or expiry. Remove those grants explicitly before rolling back.');
    }
}
