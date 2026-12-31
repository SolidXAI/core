import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { randomUUID } from 'crypto';
import { ExternalConnection } from '../entities/external-connection.entity';
import { ExternalConnectionProvider } from '../entities/external-connection-provider.entity';
import { ExternalConnectionActivity } from '../entities/external-connection-activity.entity';
import { ExternalConnectionService } from './external-connection.service';
import { AgentSession } from '../entities/agent-session.entity';
import { RequestContextService } from './request-context.service';
import { connectionAllowed, currentExternalActor, hasCapability, providerAllowed, resourceSlugs, slugPattern } from '../helpers/external-connection-permissions';
import { ExternalAvailableConnectionFilters, ExternalAvailableConnectionsResponse, ExternalExecutionRequest, ExternalExecutionResponse, ExternalExecutionErrorCode } from '../adapters/external-execution/contracts';
import { connectionScopesAllow, executionAdapter, validateExecutionInput } from '../adapters/external-execution/policy';
import { allowsAuthentication, authenticationTypes, connectionMethodActive, OAUTH } from '../adapters/external-authentication/authentication-types';

const executePermission = 'ExternalConnectionExecutionController.execute';
const safeCodes = ['CONNECTION_NOT_READY','REAUTHORIZATION_REQUIRED','INSUFFICIENT_SCOPE','DESTINATION_NOT_ALLOWED','OPERATION_NOT_ALLOWED','PROVIDER_DISABLED','PROVIDER_ERROR','PERMISSION_DENIED'];
@Injectable()
export class ExternalConnectionExecutionService {
    constructor(@InjectDataSource('default') private readonly db: DataSource,
        private readonly connections: ExternalConnectionService, private readonly ctx: RequestContextService) {}
    private readonly active = new Map<number,number>();
    private readonly rate = new Map<number,{count:number,until:number}>();
    private async actor() {
        const caller = this.ctx.getActiveUser();
        if (!caller) throw new UnauthorizedException();
        return currentExternalActor(this.db.manager, caller.sub);
    }
    /** The agent chat a call says it belongs to. Only the caller's own chat counts, and it never allows or refuses anything. */
    private async agentChat(sessionId: unknown, userId: number) {
        if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(sessionId)) return null;
        const chat = await this.db.getRepository(AgentSession).findOne({where:{sessionId,user:{id:userId}},relations:{agent:true,user:true},
            select:{id:true,sessionId:true,agent:{id:true},user:{id:true}}});
        return chat && chat.user?.id === userId ? {agentSessionId:chat.sessionId,agentId:chat.agent?.id ?? null} : null;
    }
    async availableConnections(limit = 25, offset = 0, filters: ExternalAvailableConnectionFilters = {}): Promise<ExternalAvailableConnectionsResponse> {
        const user = await this.actor();
        if (!user.permissions.includes('ExternalConnectionExecutionController.availableConnections')) throw new ForbiddenException();
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) throw new BadRequestException('Invalid pagination');
        const {id,slug,providerSlug,providerCode,ownershipType} = filters;
        if ((id !== undefined && (!Number.isSafeInteger(id) || id <= 0)) || (ownershipType !== undefined && !['personal','shared'].includes(ownershipType)) ||
            [slug,providerSlug,providerCode].some(v => v !== undefined && (typeof v !== 'string' || v.length > 80 || !slugPattern.test(v)))) throw new BadRequestException('Invalid connection filter');
        const slugs = resourceSlugs(user,'connection',['consume:read','consume:write']);
        const providers = resourceSlugs(user,'provider',['use']);
        const allowedProviders = await this.db.getRepository(ExternalConnectionProvider).find({where:{isActive:true,...(providerCode === undefined ? {} : {code:providerCode}),
            ...(providerSlug === undefined ? providers === null ? {} : {slug:In(providers)} : {slug:In(providers === null || providers.includes(providerSlug) ? [providerSlug] : [])})},select:{id:true,authenticationTypes:true}});
        // Per method, so a connection whose method was turned off is not offered.
        const where = authenticationTypes.flatMap(authenticationType => {
            const match = {...(id === undefined ? {} : {id}),...(slug === undefined ? {} : {slug}),authenticationType,providerId:In(allowedProviders.filter(p=>allowsAuthentication(p,authenticationType)).map(p=>p.id))};
            return [
            ...(ownershipType !== 'shared' && (hasCapability(user,'personal:consume:read') || hasCapability(user,'personal:consume:write')) ? [{ownershipType:'personal' as const,userId:user.sub,...match}] : []),
            ...(ownershipType !== 'personal' && (slug === undefined || slugs === null || slugs.includes(slug))
                ? [{ownershipType:'shared' as const,...match,...(slug !== undefined || slugs === null ? {} : {slug:In(slugs)})}] : []),
            ];
        });
        // An empty list of conditions would match every connection.
        if (!where.length) return {records:[],meta:{totalRecords:0,limit,offset}};
        const [rows,totalRecords] = await this.db.getRepository(ExternalConnection).findAndCount({where,relations:['provider'],order:{id:'ASC'},take:limit,skip:offset});
        return {records:rows.map(c=>({id:c.id,slug:c.slug,name:c.name,providerSlug:c.provider.slug,providerCode:c.provider.code,externalAccountName:c.externalAccountName??null,status:c.status,ownershipType:c.ownershipType,authenticationType:c.authenticationType,
            canRead:connectionAllowed(user,c,'consume:read'),canWrite:connectionAllowed(user,c,'consume:write')})),meta:{totalRecords,limit,offset}};
    }
    async execute<T = unknown>(request: ExternalExecutionRequest, source: 'api'|'backend' = 'backend', agentSessionId?: string): Promise<ExternalExecutionResponse<T>> {
        validateExecutionInput(request);
        const user = await this.actor();
        if (!user.permissions.includes(executePermission)) throw new ForbiddenException();
        const repo = this.db.getRepository(ExternalConnectionActivity);
        const c = await this.db.getRepository(ExternalConnection).findOne({where:{id:request.connectionId},relations:['provider']});
        // For unknown/unavailable connections don't reveal existence, even in per-connection audit.
        const visible = c && (connectionAllowed(user,c,'consume:read') || connectionAllowed(user,c,'consume:write'));
        const chat = agentSessionId === undefined ? null : await this.agentChat(agentSessionId, user.sub);
        const startedAt = new Date();
        const entry = repo.create({executionId:randomUUID(),connectionId:visible?c.id:null,providerId:visible?c.providerId:null,
            connectionSlug:visible?c.slug:null,providerSlug:visible?c.provider.slug:null,actorUserId:user.sub,apiKeyId:this.ctx.getActiveUser()?.apiKeyId??this.ctx.getActiveUser()?.portalApiKeyId??null,
            source:chat?'agent':source,agentSessionId:chat?.agentSessionId??null,agentId:chat?.agentId??null,correlationId:request.correlationId??null,eventType:'execute',status:'started',startedAt,tokenRefreshed:false,retryCount:0,
            api:null,operation:null,httpMethod:null,requestPath:null});
        await repo.save(entry);
        const base = {executionId:entry.executionId,connectionId:request.connectionId,providerCode:visible?c.provider.code:'',operation:request.operation};
        const finish = async (result: Omit<ExternalExecutionResponse<T>, 'executionId'|'connectionId'|'providerCode'|'operation'|'durationMs'>, status: string) => {
            entry.status=status; entry.completedAt=new Date();entry.durationMs=entry.completedAt.getTime()-startedAt.getTime();
            entry.httpStatus=result.status;entry.errorCode=result.error?.code??null;entry.errorMessage=result.error?.message??null;
            await repo.save(entry);
            return {...base,...result,durationMs:entry.durationMs};
        };
        const failure = (code: ExternalExecutionErrorCode, status: number|null, retryable=false, retryAfterMs?:number) => ({
            ok:false as const,status, headers:{},error:{code,message:code.replace(/_/g,' ').toLowerCase(),retryable,...(retryAfterMs===undefined?{}:{retryAfterMs})}
        });
        let acquired=false;
        let dispatched=false, access:'read'|'write'|undefined, unauthorized=false;
        try {
            if (!visible) throw new NotFoundException('Connection not found');
            const adapter=executionAdapter(c.provider.code), attempted=adapter.find(request.operation);
            // Record what was attempted before any check can refuse it. Only names from the catalogue, never the caller's own text.
            if (attempted) Object.assign(entry,{api:attempted.api,operation:attempted.operation.name,httpMethod:attempted.operation.method,requestPath:attempted.operation.template});
            if (!providerAllowed(user,c.provider,'use')) throw new ForbiddenException('PERMISSION_DENIED');
            if (!connectionMethodActive(c.provider,c)) throw new ForbiddenException('PROVIDER_DISABLED');
            const resolved=adapter.resolve(request,c);
            access=resolved.operation.access;
            if (!connectionAllowed(user,c,'consume:'+access as 'consume:read'|'consume:write')) throw new ForbiddenException('PERMISSION_DENIED');
            // An OAuth grant always records its scopes; an API key never does.
            if ((c.authenticationType===OAUTH && c.grantedScopes==null) || ['pending','revoked'].includes(c.status)) throw new ConflictException('CONNECTION_NOT_READY');
            if (!connectionScopesAllow(adapter,resolved.operation,c)) throw new ForbiddenException('INSUFFICIENT_SCOPE');
            entry.requestSizeBytes=Buffer.byteLength(resolved.body??'');
            await repo.save(entry);
            const now=Date.now();
            for (const [key,record] of this.rate) if(record.until<=now)this.rate.delete(key);
            const rate=this.rate.get(user.sub)??{count:0,until:now+60000};
            if(rate.count>=60 || (this.active.get(c.id)??0)>=4) return finish(failure('RATE_LIMIT_EXCEEDED',null,true,Math.max(1000,rate.until-now)),'denied');
            rate.count++;this.rate.set(user.sub,rate);this.active.set(c.id,(this.active.get(c.id)??0)+1);acquired=true;
            dispatched=true;
            let response=await this.connections.executeWithCredential(request,user.sub,entry.executionId);
            entry.tokenRefreshed=response.refreshed;
            // A rejected credential has nothing to refresh with, so a second request would fail the same way.
            if (response.status===401 && access==='read' && !response.refreshed && !response.rejected) {
                unauthorized=true;entry.retryCount=1;
                response=await this.connections.executeWithCredential(request,user.sub,entry.executionId,true);
                entry.tokenRefreshed=response.refreshed;
            }
            entry.responseSizeBytes=Buffer.byteLength(response.data??'');
            let data:any=null;
            if (response.status>=200 && response.status<300) {
                if (response.data) {try {data=JSON.parse(response.data);} catch {return finish(failure('PROVIDER_ERROR',response.status),'failed');}}
                if (!adapter.isApplicationError(data)) return finish({ok:true,status:response.status,headers:{},data},'success');
            }
            const retry=typeof response.retryAfter==='string' && /^\d+$/.test(response.retryAfter) ? Math.min(86400000,Number(response.retryAfter)*1000):undefined;
            const code:ExternalExecutionErrorCode=response.status===401?'REAUTHORIZATION_REQUIRED':response.status===429?'RATE_LIMIT_EXCEEDED':response.status===403?adapter.forbiddenCode(response.data):'PROVIDER_ERROR';
            return finish(failure(code,response.status,access==='read'&&code==='RATE_LIMIT_EXCEEDED',retry),'failed');
        } catch (e) {
            const message=e instanceof Error?e.message:'';
            if (e instanceof NotFoundException || e instanceof ForbiddenException || e instanceof BadRequestException || e instanceof UnauthorizedException) {
                const code=e instanceof NotFoundException?'CONNECTION_NOT_FOUND':e instanceof BadRequestException?'INVALID_REQUEST':safeCodes.includes(message)?message:'PERMISSION_DENIED';
                await finish(failure(code as ExternalExecutionErrorCode,null),'denied');
                throw e;
            }
            if (unauthorized && message==='REAUTHORIZATION_REQUIRED') {
                // The refresh failed, so the retry was never sent. Keep the provider's answer.
                entry.retryCount=0;
                return finish(failure('REAUTHORIZATION_REQUIRED',401),'failed');
            }
            const timeout=['ECONNABORTED','ETIMEDOUT','ERR_CANCELED'].includes(e?.code);
            const oversized=typeof message==='string' && message.includes('maxContentLength');
            const code:ExternalExecutionErrorCode=safeCodes.includes(message)?message as ExternalExecutionErrorCode:
                dispatched&&access==='write'?'EXECUTION_OUTCOME_UNKNOWN':timeout?'REQUEST_TIMEOUT':oversized?'RESPONSE_TOO_LARGE':'PROVIDER_ERROR';
            return finish(failure(code,null,access==='read'&&timeout),code==='EXECUTION_OUTCOME_UNKNOWN'?'outcome_unknown':timeout?'timeout':'failed');
        } finally {
            if(acquired){const count=(this.active.get(c.id)??1)-1;if(count)this.active.set(c.id,count);else this.active.delete(c.id);}
        }
    }
}
