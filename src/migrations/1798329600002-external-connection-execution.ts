import { MigrationInterface, QueryRunner, Table, TableColumn, TableIndex } from 'typeorm';
import { ExternalConnectionProvider } from '../entities/external-connection-provider.entity';
import { ExternalConnection } from '../entities/external-connection.entity';
import { ExternalConnectionActivity } from '../entities/external-connection-activity.entity';
import { PermissionMetadata } from '../entities/permission-metadata.entity';
import { externalSlug, providerActions, connectionActions, staticExternalPermissions } from '../helpers/external-connection-permissions';

/** Backfill immutable slugs without touching existing OAuth grants. Run before serving Pass 3 APIs. */
export class ExternalConnectionExecution1798329600002 implements MigrationInterface {
    async up(r: QueryRunner) {
        for (const [target,kind,actions] of [[ExternalConnectionProvider,'provider',providerActions],[ExternalConnection,'connection',connectionActions]] as const) {
            const meta=r.connection.getMetadata(target);
            let table=await r.getTable(meta.tablePath);
            if(!table)throw new Error('Run CreateExternalConnections first');
            if(!table.findColumnByName('slug')) {
                await r.addColumn(table,new TableColumn({name:'slug',type:'varchar',length:'80',isNullable:true}));
                table=await r.getTable(meta.tablePath);
            }
            const rows=await r.manager.createQueryBuilder().select(['x.id AS id','x.name AS name','x.slug AS slug']).from(meta.tablePath,'x').orderBy('x.id','ASC').getRawMany();
            const used=new Set<string>(rows.filter(x=>x.slug).map(x=>x.slug));
            const repo=r.manager.getRepository(PermissionMetadata);
            for(const row of rows){
                let slug=row.slug;
                if(!slug){
                    let base:string;try{base=externalSlug(row.name);}catch{base=kind;}
                    slug=base;let attempt=1;
                    while(used.has(slug)||await repo.existsBy({name:'external-connection:'+kind+':'+slug+':'+actions[0]}))slug=base.slice(0,65)+'-'+row.id+(attempt++===1?'':'-'+attempt);
                    used.add(slug);
                    await r.manager.createQueryBuilder().update(meta.tablePath).set({slug}).where('id = :id',{id:row.id}).execute();
                }
                for(const action of actions){
                    const name='external-connection:'+kind+':'+slug+':'+action;
                    if(!await repo.existsBy({name}))await repo.save(repo.create({name}));
                }
            }
            const col=table.findColumnByName('slug');
            if(col.isNullable){const required=col.clone();required.isNullable=false;await r.changeColumn(table,col,required);}
            table=await r.getTable(meta.tablePath);
            if(!table.indices.some(i=>i.isUnique&&i.columnNames.length===1&&i.columnNames[0]==='slug')){
                const idx=meta.indices.find(i=>i.isUnique&&i.columns.some(c=>c.propertyName==='slug'));
                await r.createIndex(table,TableIndex.create(idx));
            }
            if(kind==='provider'){
                table=await r.getTable(meta.tablePath);
                for(const idx of table.indices.filter(i=>i.isUnique&&i.columnNames.length===1&&i.columnNames[0]==='code'))await r.dropIndex(table,idx);
                for(const unique of table.uniques.filter(i=>i.columnNames.length===1&&i.columnNames[0]==='code'))await r.dropUniqueConstraint(table,unique);
                table=await r.getTable(meta.tablePath);
                if(!table.indices.some(i=>!i.isUnique&&i.columnNames.length===1&&i.columnNames[0]==='code'))await r.createIndex(table,TableIndex.create(meta.indices.find(i=>!i.isUnique&&i.columns.some(c=>c.propertyName==='code'))));
            }
        }
        const repo=r.manager.getRepository(PermissionMetadata);
        for(const name of staticExternalPermissions)if(!await repo.existsBy({name}))await repo.save(repo.create({name}));
        const meta=r.connection.getMetadata(ExternalConnectionActivity);
        if(!await r.hasTable(meta.tablePath)){const table=Table.create(meta,r.connection.driver);table.indices=meta.indices.map(i=>TableIndex.create(i));await r.createTable(table,true,true,true);}
    }
    async down(){throw new Error('Cannot safely roll back stable permission keys and execution audit history');}
}
