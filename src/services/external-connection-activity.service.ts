import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, IsNull, FindOptionsWhere, MoreThanOrEqual, LessThan, And } from 'typeorm';
import { ExternalConnectionActivity } from '../entities/external-connection-activity.entity';
import { ExternalConnection } from '../entities/external-connection.entity';
import { currentExternalActor, resourceSlugs, slugPattern } from '../helpers/external-connection-permissions';
import { RequestContextService } from './request-context.service';

export interface ExternalActivityFilters { connectionSlug?: string; providerSlug?: string; status?: string; eventType?: string; actorUserId?: string; from?: string; to?: string; }

@Injectable()
export class ExternalConnectionActivityService {
    constructor(@InjectDataSource('default') private readonly db: DataSource, private readonly context: RequestContextService) {}
    private async scope() {
        const caller=this.context.getActiveUser();if(!caller)throw new UnauthorizedException();
        const user=await currentExternalActor(this.db.manager,caller.sub);
        const slugs=resourceSlugs(user,'connection',['activity:view']);
        const rows=await this.db.getRepository(ExternalConnection).find({where:[
            {ownershipType:'personal',userId:user.sub},{ownershipType:'shared',...(slugs===null?{}:{slug:In(slugs)})}
        ],relations:['provider'],select:{id:true,name:true,slug:true,providerId:true,provider:{id:true,name:true,slug:true}}});
        return { rows, where: [{connectionId:In(rows.map(r=>r.id))}, {connectionId:IsNull(),...(slugs===null?{}:{actorUserId:user.sub})}] };
    }
    private view(a:ExternalConnectionActivity) {
        // CommonEntity uses class-level Exclude: explicit safe projection.
        const {id,executionId,connectionId,providerId,connectionSlug,providerSlug,actorUserId,apiKeyId,source,correlationId,eventType,api,operation,httpMethod,requestPath,status,httpStatus,startedAt,completedAt,durationMs,tokenRefreshed,retryCount,requestSizeBytes,responseSizeBytes,errorCode,errorMessage}=a;
        return {id,executionId,connectionId,providerId,connectionSlug,providerSlug,actorUserId,apiKeyId,source,correlationId,eventType,api,operation,httpMethod,requestPath,status,httpStatus,startedAt,completedAt,durationMs,tokenRefreshed,retryCount,requestSizeBytes,responseSizeBytes,errorCode,errorMessage};
    }
    async findMany(limit:number,offset:number,filters:ExternalActivityFilters|string = {}) {
        if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0)throw new BadRequestException('Invalid pagination');
        const f = typeof filters === 'string' ? {connectionSlug:filters} : filters;
        const match: FindOptionsWhere<ExternalConnectionActivity> = {};
        for (const key of ['connectionSlug','providerSlug'] as const) {
            const value=f[key]; if(value!==undefined && (typeof value!=='string'||value.length>80||!slugPattern.test(value))) throw new BadRequestException('Invalid resource slug');
            if(value) match[key]=value;
        }
        if(f.status!==undefined) { if(!['started','success','failed','denied','timeout','outcome_unknown'].includes(f.status)) throw new BadRequestException('Invalid activity status'); match.status=f.status; }
        if(f.eventType!==undefined) { if(!['execute','authorize','set_credential','test','refresh','revoke'].includes(f.eventType)) throw new BadRequestException('Invalid activity event'); match.eventType=f.eventType; }
        if(f.actorUserId!==undefined) { const id=Number(f.actorUserId); if(typeof f.actorUserId!=='string'||!/^\d+$/.test(f.actorUserId)||!Number.isSafeInteger(id)||id<1)throw new BadRequestException('Invalid actor'); match.actorUserId=id; }
        const parseDate=(v?:string)=>{if(v===undefined)return undefined;if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(v)||!Number.isFinite(Date.parse(v)))throw new BadRequestException('Invalid activity date');return new Date(v);};
        const from=parseDate(f.from),to=parseDate(f.to);
        if(from&&to&&from>=to)throw new BadRequestException('Invalid date range');
        if(from||to)match.startedAt=from&&to?And(MoreThanOrEqual(from),LessThan(to)):from?MoreThanOrEqual(from):LessThan(to!);
        const scope=await this.scope();
        // AND with each authorization branch; an actor filter must not overwrite the own-activity restriction.
        const where=scope.where.filter(w=>!('actorUserId' in w)||w.actorUserId===undefined||match.actorUserId===undefined||w.actorUserId===match.actorUserId).map(w=>({...match,...w}));
        const [rows,totalRecords]=where.length?await this.db.getRepository(ExternalConnectionActivity).findAndCount({where,take:limit,skip:offset,order:{id:'DESC'}}):[[],0];
        const connections=scope.rows.map(c=>({slug:c.slug,name:c.name,providerSlug:c.provider?.slug})).filter(c=>c.slug&&c.providerSlug);
        const providers=Array.from(new Map(scope.rows.filter(c=>c.provider?.slug).map(c=>[c.provider.slug,{slug:c.provider.slug,name:c.provider.name}])).values());
        return {records:rows.map(r=>this.view(r)),meta:{totalRecords,limit,offset},filterOptions:{connections,providers}};
    }
    async findOne(id:number) {
        const row=await this.db.getRepository(ExternalConnectionActivity).findOne({where:(await this.scope()).where.map(w=>({...w,id}))});
        if(!row)throw new NotFoundException('Activity not found');return this.view(row);
    }
}
