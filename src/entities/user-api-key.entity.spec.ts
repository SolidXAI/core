import 'reflect-metadata';
import { Column, DataSource, Entity, getMetadataArgsStorage, PrimaryColumn, VirtualColumn } from 'typeorm';
import { UserApiKey } from './user-api-key.entity';

// Exercise the real virtual-column query under both naming strategies, without a live database.
describe('API key legacy status projection', () => {
    it.each(['encryptedKey', 'encrypted_key'])('projects only encryption availability when the column is named %s', async databaseName => {
        const options = getMetadataArgsStorage().columns.find(column => column.target === UserApiKey && column.propertyName === 'isLegacy')!.options;
        class KeyProjection {}
        Entity('key_projection')(KeyProjection);
        PrimaryColumn({ type: 'int' })(KeyProjection.prototype, 'id');
        Column({ name: databaseName, type: 'text', select: false })(KeyProjection.prototype, 'encryptedKey');
        VirtualColumn({ type: 'boolean', query: options.query! })(KeyProjection.prototype, 'isLegacy');
        const source = new DataSource({ type: 'postgres', entities: [KeyProjection] });
        await (source as any).buildMetadatas();
        const sql = source.getRepository(KeyProjection).createQueryBuilder('key').getSql();
        expect(sql).toContain(`CASE WHEN "key"."${databaseName}" IS NULL OR "key"."${databaseName}" = '' THEN 1 ELSE 0 END`);
        expect(sql).not.toContain(`"key"."${databaseName}" AS`);
        expect(sql).toContain('AS "key_isLegacy"');
    });
});
