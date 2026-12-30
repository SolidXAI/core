import { ConflictException } from '@nestjs/common';
import { ExternalConnectionExecutionService } from './external-connection-execution.service';
import { ExternalConnectionActivity } from '../entities/external-connection-activity.entity';
import { ExternalConnection } from '../entities/external-connection.entity';
import { AgentSession } from '../entities/agent-session.entity';
import { User } from '../entities/user.entity';

const request:any={connectionId:42,operation:'gmail.messages.list',query:{q:'private search terms'}};
function setup() {
    const permissions = ['ExternalConnectionExecutionController.execute','external-connection:provider:work-google:use','external-connection:connection:accounts-mail:consume:read'];
    const user:any={id:1,active:true,roles:[{name:'Accounts',permissions:permissions.map(name=>({name}))}]};
    const c:any={id:42,slug:'accounts-mail',providerId:12,provider:{id:12,slug:'work-google',code:'google',isActive:true,authenticationTypes:['oauth2_authorization_code']},authenticationType:'oauth2_authorization_code',ownershipType:'shared',grantedScopes:'https://www.googleapis.com/auth/gmail.readonly'};
    const records:any[]=[];
    const activity={create:(row:any)=>row,save:jest.fn(async(row:any)=>{records.push({...row});return row;})};
    const chats={findOne:jest.fn(async(_q:any):Promise<any>=>({sessionId:'chat-1',agent:{id:8},user:{id:1}}))};
    const db:any={manager:{findOne:jest.fn(async(type:any)=>type===User?user:c)},getRepository:(type:any)=>type===ExternalConnectionActivity?activity:type===ExternalConnection?{findOne:async()=>c}:type===AgentSession?chats:null};
    const connections:any={executeWithCredential:jest.fn(async()=>({status:200,data:'{"messages":[{"id":"abc"}]}',refreshed:false}))};
    const svc=new ExternalConnectionExecutionService(db,connections,{getActiveUser:()=>({sub:1})} as any);
    return {svc,user,c,records,connections,activity,chats};
}
describe('external connection execution orchestration',()=>{
    it('links a call to the caller\'s own agent chat, with the agent taken from the chat',async()=>{
        const h=setup();await h.svc.execute(request,'api','chat-1');
        expect(h.chats.findOne.mock.calls[0][0].where).toEqual({sessionId:'chat-1',user:{id:1}});
        for(const r of h.records)expect(r).toMatchObject({source:'agent',agentSessionId:'chat-1',agentId:8});
    });
    it('ignores a chat that is unknown, belongs to someone else or is malformed, and still runs the call',async()=>{
        for(const chat of [null,{sessionId:'chat-1',agent:{id:8},user:{id:2}}]){
            const h=setup();h.chats.findOne.mockResolvedValueOnce(chat);
            expect(await h.svc.execute(request,'api','chat-1')).toMatchObject({ok:true});
            expect(h.records[0]).toMatchObject({source:'api',agentSessionId:null,agentId:null});
        }
        const h=setup();await h.svc.execute(request,'api','bad id\n');await h.svc.execute(request,'backend');
        expect(h.chats.findOne).not.toHaveBeenCalled();
        expect(h.records[h.records.length-1]).toMatchObject({source:'backend',agentId:null});
    });
    it('gives no access through a chat',async()=>{
        const h=setup();h.user.roles[0].permissions=h.user.roles[0].permissions.filter((p:any)=>!p.name.includes(':consume:'));
        await expect(h.svc.execute(request,'api','chat-1')).rejects.toThrow('Connection not found');
        expect(h.connections.executeWithCredential).not.toHaveBeenCalled();
        expect(h.records[h.records.length-1]).toMatchObject({status:'denied',source:'agent',agentId:8});
    });
    it('records a started audit before dispatch, returns data without secrets or raw query in audit',async()=>{
        const h=setup();
        h.connections.executeWithCredential.mockImplementationOnce(async(_r:any,_user:any,executionId:any)=>{
            expect(h.records.some(x=>x.executionId===executionId&&x.status==='started')).toBe(true);
            return {status:200,data:'{"messages":[]}',refreshed:false};
        });
        const result=await h.svc.execute(request,'api');
        expect(result).toMatchObject({ok:true,status:200,data:{messages:[]}});
        expect(h.records[h.records.length-1]).toMatchObject({status:'success',api:'gmail',operation:'gmail.messages.list',httpMethod:'GET',requestPath:'/gmail/v1/users/me/messages',connectionSlug:'accounts-mail',providerSlug:'work-google'});
        expect(JSON.stringify(h.records)).not.toContain('private search terms');
    });
    it('denies cross-owner personal access and never dispatches',async()=>{
        const h=setup();h.c.ownershipType='personal';h.c.userId=2;
        await expect(h.svc.execute(request)).rejects.toThrow('Connection not found');
        expect(h.connections.executeWithCredential).not.toHaveBeenCalled();
        expect(h.records[h.records.length-1]).toMatchObject({status:'denied',connectionId:null});
    });
    it('rejects writes for read-only role even if provider granted send scope',async()=>{
        const h=setup();h.c.grantedScopes='https://www.googleapis.com/auth/gmail.send';
        await expect(h.svc.execute({...request,query:undefined,operation:'gmail.messages.send',body:{raw:'abc'}})).rejects.toThrow('PERMISSION_DENIED');
        expect(h.connections.executeWithCredential).not.toHaveBeenCalled();
    });
    it('retries safe read once after 401',async()=>{
        const h=setup();h.connections.executeWithCredential.mockResolvedValueOnce({status:401,data:'{}',refreshed:false}).mockResolvedValueOnce({status:200,data:'{}',refreshed:true});
        expect(await h.svc.execute(request)).toMatchObject({ok:true,status:200});
        expect(h.connections.executeWithCredential).toHaveBeenCalledTimes(2);
        expect(h.records[h.records.length-1]).toMatchObject({retryCount:1,tokenRefreshed:true});
    });
    it.each([
        ['google','API disabled (details)',{error:{status:'PERMISSION_DENIED',errors:[{reason:'forbidden'}],details:[{reason:'SERVICE_DISABLED'}]}},'PROVIDER_API_DISABLED',false],
        ['google','API disabled (errors)',{error:{errors:[{reason:'accessNotConfigured'}]}},'PROVIDER_API_DISABLED',false],
        ['google','missing scope',{error:{errors:[{reason:'insufficientPermissions'}],details:[{reason:'ACCESS_TOKEN_SCOPE_INSUFFICIENT'}]}},'INSUFFICIENT_SCOPE',false],
        ['google','rate limit',{error:{errors:[{reason:'userRateLimitExceeded'}]}},'RATE_LIMIT_EXCEEDED',true],
        ['google','unknown reason',{error:{errors:[{reason:'domainPolicy'}]}},'PROVIDER_ACCESS_DENIED',false],
        ['google','inherited key as reason',{error:{errors:[{reason:'constructor'}]}},'PROVIDER_ACCESS_DENIED',false],
        ['google','unexpected shape',{error:{errors:'nope',details:[null]}},'PROVIDER_ACCESS_DENIED',false],
        ['github','any reason',{message:'Forbidden'},'PROVIDER_ACCESS_DENIED',false],
    ])('reports why %s answered 403: %s',async(provider,_case,body:any,code,retryable)=>{
        const h=setup();
        let call=request;
        if(provider==='github'){h.c.provider.code='github';h.c.grantedScopes='read:user';call={connectionId:42,operation:'github.user'};}
        h.connections.executeWithCredential.mockResolvedValueOnce({status:403,data:JSON.stringify({...body,note:'private provider text'}),refreshed:false});
        const result=await h.svc.execute(call);
        expect(result).toMatchObject({ok:false,status:403,error:{code,retryable}});
        expect(h.records[h.records.length-1]).toMatchObject({status:'failed',httpStatus:403,errorCode:code});
        expect(JSON.stringify([result,h.records])).not.toContain('private provider text');
        expect(h.connections.executeWithCredential).toHaveBeenCalledTimes(1);
    });
    it.each(['','<html>Forbidden</html>','null'])('handles a 403 without a JSON error: %p',async data=>{
        const h=setup();h.connections.executeWithCredential.mockResolvedValueOnce({status:403,data,refreshed:false});
        expect(await h.svc.execute(request)).toMatchObject({ok:false,error:{code:'PROVIDER_ACCESS_DENIED'}});
    });
    it('does not retry a rejected credential that cannot be refreshed, and records the 401',async()=>{
        const h=setup();h.connections.executeWithCredential.mockResolvedValueOnce({status:401,data:'{}',refreshed:false,rejected:true});
        expect(await h.svc.execute(request)).toMatchObject({ok:false,status:401,error:{code:'REAUTHORIZATION_REQUIRED'}});
        expect(h.connections.executeWithCredential).toHaveBeenCalledTimes(1);
        expect(h.records[h.records.length-1]).toMatchObject({status:'failed',httpStatus:401,errorCode:'REAUTHORIZATION_REQUIRED',retryCount:0});
    });
    it('keeps the 401 and counts no retry when the refresh fails',async()=>{
        const h=setup();h.connections.executeWithCredential.mockResolvedValueOnce({status:401,data:'{}',refreshed:false}).mockRejectedValueOnce(new ConflictException('REAUTHORIZATION_REQUIRED'));
        expect(await h.svc.execute(request)).toMatchObject({ok:false,status:401,error:{code:'REAUTHORIZATION_REQUIRED'}});
        expect(h.records[h.records.length-1]).toMatchObject({httpStatus:401,retryCount:0});
    });
    it('does not retry an ambiguous write transport failure',async()=>{
        const h=setup();h.c.grantedScopes='https://www.googleapis.com/auth/gmail.send';
        h.user.roles[0].permissions.push({name:'external-connection:connection:accounts-mail:consume:write'});
        h.connections.executeWithCredential.mockRejectedValueOnce(Object.assign(new Error('timeout'),{code:'ECONNABORTED'}));
        expect(await h.svc.execute({...request,query:undefined,operation:'gmail.messages.send',body:{raw:'abc'}})).toMatchObject({ok:false,error:{code:'EXECUTION_OUTCOME_UNKNOWN',retryable:false}});
        expect(h.connections.executeWithCredential).toHaveBeenCalledTimes(1);
        expect(h.records[h.records.length-1]).toMatchObject({status:'outcome_unknown'});
    });
    it('records which operation was refused, without its parameters or body',async()=>{
        const h=setup();
        await expect(h.svc.execute({connectionId:42,operation:'gmail.labels.create',body:{name:'private label'}})).rejects.toThrow('PERMISSION_DENIED');
        expect(h.records[h.records.length-1]).toMatchObject({status:'denied',errorCode:'PERMISSION_DENIED',api:'gmail',operation:'gmail.labels.create',httpMethod:'POST',requestPath:'/gmail/v1/users/me/labels'});
        expect(JSON.stringify(h.records)).not.toContain('private label');
    });
    it('records the refused operation when provider use is missing',async()=>{
        const h=setup();h.user.roles[0].permissions=h.user.roles[0].permissions.filter((p:any)=>!p.name.includes(':provider:'));
        await expect(h.svc.execute(request)).rejects.toThrow('PERMISSION_DENIED');
        expect(h.records[h.records.length-1]).toMatchObject({status:'denied',operation:'gmail.messages.list'});
    });
    it('does not record an operation for a connection the caller cannot see, or an unlisted name',async()=>{
        const hidden=setup();hidden.c.ownershipType='personal';hidden.c.userId=2;
        await expect(hidden.svc.execute(request)).rejects.toThrow('Connection not found');
        expect(hidden.records[hidden.records.length-1]).toMatchObject({api:null,operation:null,requestPath:null});
        const unlisted=setup();
        await expect(unlisted.svc.execute({connectionId:42,operation:'private.name'})).rejects.toThrow('OPERATION_NOT_ALLOWED');
        expect(unlisted.records[unlisted.records.length-1]).toMatchObject({errorCode:'OPERATION_NOT_ALLOWED',operation:null});
        expect(JSON.stringify(unlisted.records)).not.toContain('private.name');
    });
    it('records a malformed request as invalid, not as a permission problem',async()=>{
        const h=setup();
        await expect(h.svc.execute({connectionId:42,operation:'gmail.messages.get',params:{id:'../labels'}})).rejects.toThrow('Invalid operation parameters');
        expect(h.records[h.records.length-1]).toMatchObject({status:'denied',errorCode:'INVALID_REQUEST',operation:'gmail.messages.get'});
        expect(JSON.stringify(h.records)).not.toContain('../labels');
        expect(h.connections.executeWithCredential).not.toHaveBeenCalled();
    });
    it.each([['pending',null],['revoked',null],['error',null],['pending','https://www.googleapis.com/auth/gmail.readonly']])('reports a %s connection with scopes %p as not ready',async(status,grantedScopes)=>{
        const h=setup();h.c.status=status;h.c.grantedScopes=grantedScopes;
        expect(await h.svc.execute(request)).toMatchObject({ok:false,status:null,error:{code:'CONNECTION_NOT_READY',retryable:false}});
        expect(h.records[h.records.length-1]).toMatchObject({status:'failed',errorCode:'CONNECTION_NOT_READY',operation:'gmail.messages.list'});
        expect(h.connections.executeWithCredential).not.toHaveBeenCalled();
    });
    it('checks permission before revealing that a connection is not ready',async()=>{
        const h=setup();h.c.status='pending';h.c.grantedScopes=null;
        await expect(h.svc.execute({connectionId:42,operation:'gmail.labels.create',body:{name:'x'}})).rejects.toThrow('PERMISSION_DENIED');
    });
    it('still reports a missing scope on a connected account',async()=>{
        const h=setup();h.c.status='connected';h.c.grantedScopes='openid email';
        await expect(h.svc.execute(request)).rejects.toThrow('INSUFFICIENT_SCOPE');
        expect(h.records[h.records.length-1]).toMatchObject({errorCode:'INSUFFICIENT_SCOPE',operation:'gmail.messages.list'});
    });
    it('fails closed if initial audit cannot be persisted',async()=>{
        const h=setup();h.activity.save.mockRejectedValueOnce(new Error('database unavailable'));
        await expect(h.svc.execute(request)).rejects.toThrow('database unavailable');
        expect(h.connections.executeWithCredential).not.toHaveBeenCalled();
    });
    describe('API key connections',()=>{
        const call:any={connectionId:42,operation:'github.user'};
        function keySetup() {
            const h=setup();
            h.c.provider.code='github';h.c.provider.authenticationTypes=['oauth2_authorization_code','api_key'];
            Object.assign(h.c,{authenticationType:'api_key',status:'connected',grantedScopes:null});
            return h;
        }
        it('runs without recorded scopes',async()=>{
            const h=keySetup();
            expect(await h.svc.execute(call)).toMatchObject({ok:true,status:200});
        });
        it('still applies SolidX permissions',async()=>{
            const h=keySetup();h.user.roles[0].permissions=h.user.roles[0].permissions.filter(p=>!p.name.endsWith('consume:read'));
            await expect(h.svc.execute(call)).rejects.toThrow();
            expect(h.connections.executeWithCredential).not.toHaveBeenCalled();
        });
        it.each(['pending','revoked'])('is not ready while %s',async status=>{
            const h=keySetup();h.c.status=status;
            expect(await h.svc.execute(call)).toMatchObject({ok:false,error:{code:'CONNECTION_NOT_READY'}});
            expect(h.connections.executeWithCredential).not.toHaveBeenCalled();
        });
        it('stops as soon as the provider turns keys off, while OAuth keeps working',async()=>{
            const h=keySetup();h.c.provider.authenticationTypes=['oauth2_authorization_code'];
            await expect(h.svc.execute(call)).rejects.toThrow('PROVIDER_DISABLED');
            expect(h.records[h.records.length-1]).toMatchObject({status:'denied',errorCode:'PROVIDER_DISABLED'});
            Object.assign(h.c,{authenticationType:'oauth2_authorization_code',grantedScopes:'read:user'});
            expect(await h.svc.execute(call)).toMatchObject({ok:true});
        });
    });
});
