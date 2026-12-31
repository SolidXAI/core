import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';
import { ExternalConnectionProvider } from '../entities/external-connection-provider.entity';
import { ExternalConnection } from '../entities/external-connection.entity';
import { API_KEY, OAUTH } from '../adapters/external-authentication/authentication-types';

/** Providers allow a list of methods and each connection uses one. Everything that exists already is OAuth. */
export class ExternalAuthenticationMethods1798329600003 implements MigrationInterface {
    async up(r: QueryRunner) {
        const provider = r.connection.getMetadata(ExternalConnectionProvider), connection = r.connection.getMetadata(ExternalConnection);
        for (const [meta, property, value] of [
            [provider, 'authenticationTypes', JSON.stringify([OAUTH])],
            [connection, 'authenticationType', OAUTH],
        ] as const) {
            const table = await r.getTable(meta.tablePath);
            if (!table) throw new Error('Run CreateExternalConnections first');
            const name = meta.findColumnWithPropertyName(property).databaseName;
            // The default fills existing rows, so no grant has to be touched.
            if (!table.findColumnByName(name)) await r.addColumn(table, new TableColumn({ name, type: 'varchar', length: '255', isNullable: false, default: `'${value}'` }));
        }
        // A provider that allows only API keys has no OAuth client.
        for (const property of ['clientId', 'clientSecret', 'authorizationUrl', 'tokenUrl', 'profileUrl', 'scopes'])
            await this.nullable(r, provider.findColumnWithPropertyName(property).databaseName, true);
    }
    async down(r: QueryRunner) {
        const provider = r.connection.getMetadata(ExternalConnectionProvider), connection = r.connection.getMetadata(ExternalConnection);
        const used = await r.manager.createQueryBuilder().select('COUNT(*)', 'count').from(connection.tablePath, 'x')
            .where(`x.${connection.findColumnWithPropertyName('authenticationType').databaseName} = :type`, { type: API_KEY }).getRawOne();
        const keyOnly = await r.manager.createQueryBuilder().select('COUNT(*)', 'count').from(provider.tablePath, 'x')
            .where(`x.${provider.findColumnWithPropertyName('clientId').databaseName} IS NULL`).getRawOne();
        if (Number(used.count) || Number(keyOnly.count)) throw new Error('Remove API key connections and API-key-only providers before rolling back');
        for (const property of ['clientId', 'clientSecret', 'authorizationUrl', 'tokenUrl', 'profileUrl', 'scopes'])
            await this.nullable(r, provider.findColumnWithPropertyName(property).databaseName, false);
        await r.dropColumn(connection.tablePath, connection.findColumnWithPropertyName('authenticationType').databaseName);
        await r.dropColumn(provider.tablePath, provider.findColumnWithPropertyName('authenticationTypes').databaseName);
    }
    private async nullable(r: QueryRunner, name: string, isNullable: boolean) {
        const table = await r.getTable(r.connection.getMetadata(ExternalConnectionProvider).tablePath), column = table.findColumnByName(name);
        if (!column || column.isNullable === isNullable) return;
        const next = column.clone(); next.isNullable = isNullable;
        await r.changeColumn(table, column, next);
    }
}
