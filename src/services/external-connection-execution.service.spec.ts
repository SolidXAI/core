import { ExternalConnectionExecutionService } from './external-connection-execution.service';
import { ExternalConnectionActivity } from '../entities/external-connection-activity.entity';
import { ExternalConnection } from '../entities/external-connection.entity';
import { User } from '../entities/user.entity';

const request:any={connectionId:42,api:'gmail',method:'GET',path:'/gmail/v1/users/me/messages',query:{q:'private search terms'}};
function setup() {
    const permissions = ['ExternalConnectionExecutionController.execute','external-connection:provider:work-google:use','external-connection:connection:accounts-mail:consume:read'];
    const user:any={id:1,active:true,roles:[{name:'Accounts',permissions:permissions.map(name=>({name}))}]};
    const c:any={id:42,slug:'accounts-mail',providerId:12,provider:{id:12,slug:'work-google',code:'google',isActive:true},ownershipType:'shared',grantedScopes:'https://www.googleapis.com/auth/gmail.readonly'};
    const records:any[]=[];
    const activity={create:(row:any)=>row,save:jest.fn(async(row:any)=>{records.push({...row});return row;})};
    const db:any={manager:{findOne:jest.fn(async(type:any)=>type===User?user:c)},getRepository:(type:any)=>type===ExternalConnectionActivity?activity:type===ExternalConnection?{findOne:async()=>c}:null};
    const connections:any={executeWithCredential:jest.fn(async()=>({status:200,data:'{"messages":[{"id":"abc"}]}',refreshed:false}))};
    const svc=new ExternalConnectionExecutionService(db,connections,{getActiveUser:()=>({sub:1})} as any);
    return {svc,user,c,records,connections,activity};
}
describe('external connection execution orchestration',()=>{
    it('records a started audit before dispatch, returns data without secrets or raw query in audit',async()=>{
        const h=setup();
        h.connections.executeWithCredential.mockImplementationOnce(async(_r:any,_user:any,executionId:any)=>{
            expect(h.records.some(x=>x.executionId===executionId&&x.status==='started')).toBe(true);
            return {status:200,data:'{"messages":[]}',refreshed:false};
        });
        const result=await h.svc.execute(request,'api');
        expect(result).toMatchObject({ok:true,status:200,data:{messages:[]}});
        expect(h.records[h.records.length-1]).toMatchObject({status:'success',requestPath:'/gmail/v1/users/me/messages',connectionSlug:'accounts-mail',providerSlug:'work-google'});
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
        await expect(h.svc.execute({...request,query:undefined,method:'POST',path:'/gmail/v1/users/me/messages/send',body:{raw:'abc'}})).rejects.toThrow('PERMISSION_DENIED');
        expect(h.connections.executeWithCredential).not.toHaveBeenCalled();
    });
    it('retries safe read once after 401',async()=>{
        const h=setup();h.connections.executeWithCredential.mockResolvedValueOnce({status:401,data:'{}',refreshed:false}).mockResolvedValueOnce({status:200,data:'{}',refreshed:true});
        expect(await h.svc.execute(request)).toMatchObject({ok:true,status:200});
        expect(h.connections.executeWithCredential).toHaveBeenCalledTimes(2);
        expect(h.records[h.records.length-1]).toMatchObject({retryCount:1,tokenRefreshed:true});
    });
    it('does not retry an ambiguous write transport failure',async()=>{
        const h=setup();h.c.grantedScopes='https://www.googleapis.com/auth/gmail.send';
        h.user.roles[0].permissions.push({name:'external-connection:connection:accounts-mail:consume:write'});
        h.connections.executeWithCredential.mockRejectedValueOnce(Object.assign(new Error('timeout'),{code:'ECONNABORTED'}));
        expect(await h.svc.execute({...request,query:undefined,method:'POST',path:'/gmail/v1/users/me/messages/send',body:{raw:'abc'}})).toMatchObject({ok:false,error:{code:'EXECUTION_OUTCOME_UNKNOWN',retryable:false}});
        expect(h.connections.executeWithCredential).toHaveBeenCalledTimes(1);
        expect(h.records[h.records.length-1]).toMatchObject({status:'outcome_unknown'});
    });
    it('fails closed if initial audit cannot be persisted',async()=>{
        const h=setup();h.activity.save.mockRejectedValueOnce(new Error('database unavailable'));
        await expect(h.svc.execute(request)).rejects.toThrow('database unavailable');
        expect(h.connections.executeWithCredential).not.toHaveBeenCalled();
    });
});
