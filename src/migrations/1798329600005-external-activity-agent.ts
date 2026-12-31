import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';
import { ExternalConnectionActivity } from '../entities/external-connection-activity.entity';

/** Which agent chat a call belongs to. Empty for calls made before this, and for calls from outside a chat. */
export class ExternalActivityAgent1798329600005 implements MigrationInterface {
    private columns(r: QueryRunner) {
        const meta = r.connection.getMetadata(ExternalConnectionActivity);
        return { path: meta.tablePath, names: (['agentSessionId', 'agentId'] as const).map(p => meta.findColumnWithPropertyName(p).databaseName) };
    }
    async up(r: QueryRunner) {
        const { path, names: [session, agent] } = this.columns(r);
        const table = await r.getTable(path);
        if (!table) throw new Error('Run ExternalConnectionExecution first');
        if (!table.findColumnByName(session)) await r.addColumn(table, new TableColumn({ name: session, type: 'varchar', length: '128', isNullable: true }));
        if (!table.findColumnByName(agent)) await r.addColumn(table, new TableColumn({ name: agent, type: 'integer', isNullable: true }));
    }
    async down(r: QueryRunner) {
        const { path, names } = this.columns(r);
        for (const name of names) await r.dropColumn(path, name);
    }
}
