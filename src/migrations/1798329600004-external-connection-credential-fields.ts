import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';
import { ExternalConnection } from '../entities/external-connection.entity';

/** Values some providers need next to the key, such as Atlassian's site and email. Existing connections have none. */
export class ExternalConnectionCredentialFields1798329600004 implements MigrationInterface {
    private column(r: QueryRunner) {
        return r.connection.getMetadata(ExternalConnection).findColumnWithPropertyName('credentialFields');
    }
    async up(r: QueryRunner) {
        const table = await r.getTable(r.connection.getMetadata(ExternalConnection).tablePath);
        if (!table) throw new Error('Run CreateExternalConnections first');
        const column = this.column(r);
        if (!table.findColumnByName(column.databaseName)) await r.addColumn(table, new TableColumn({ name: column.databaseName, type: r.connection.driver.normalizeType(column), isNullable: true }));
    }
    async down(r: QueryRunner) {
        const table = await r.getTable(r.connection.getMetadata(ExternalConnection).tablePath), name = this.column(r).databaseName;
        if (!table?.findColumnByName(name)) return;
        const used = await r.manager.createQueryBuilder().select('COUNT(*)', 'count').from(table.name, 'x').where(`x.${name} IS NOT NULL`).getRawOne();
        if (Number(used.count)) throw new Error('Remove connections that store a site or email before rolling back');
        await r.dropColumn(table, name);
    }
}
