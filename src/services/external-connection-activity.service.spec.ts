import { ExternalConnectionActivityService } from './external-connection-activity.service';
import { ExternalConnection } from '../entities/external-connection.entity';
import { ExternalConnectionActivity } from '../entities/external-connection-activity.entity';
import { AgentRegistry } from '../entities/agent-registry.entity';
import { In, IsNull } from 'typeorm';
import metadata from '../seeders/seed-data/solid-core-metadata.json';

function setup(wildcard=false) {
    const user={id:7,active:true,roles:[{name:'Audit',permissions:[{name:`external-connection:connection:${wildcard?'*':'work-mail'}:activity:view`}]}]};
    const connection={id:9,name:'Work Mail',slug:'work-mail',providerId:4,provider:{id:4,name:'Google Mail',slug:'google-mail'}};
    const connections={find:jest.fn(async()=>[connection])};
    const activities={findAndCount:jest.fn(async(_query:any)=>[[{id:1,connectionSlug:'work-mail',providerSlug:'google-mail',status:'success',agentId:8,agentSessionId:'chat-1',accessToken:'must not return'}],1])};
    const db={manager:{findOne:jest.fn(async()=>user)},getRepository:jest.fn((entity:any)=>entity===ExternalConnection?connections:entity===ExternalConnectionActivity?activities:entity===AgentRegistry?{find:async()=>[{id:8,title:'Support agent'}]}:null)};
    return {connections,activities,service:new ExternalConnectionActivityService(db as any,{getActiveUser:()=>({sub:7})} as any)};
}
describe('External connection activity filters',()=>{
    it('applies provider, connection, outcome, event and date filters to every authorization branch',async()=>{
        const h=setup();const result=await h.service.findMany(25,0,{providerSlug:'google-mail',connectionSlug:'work-mail',status:'outcome_unknown',eventType:'execute',from:'2026-12-01T00:00:00Z',to:'2026-12-27T00:00:00Z'});
        const q=h.activities.findAndCount.mock.calls[0][0];
        expect(q.where).toHaveLength(2);
        for(const w of q.where)expect(w).toMatchObject({providerSlug:'google-mail',connectionSlug:'work-mail',status:'outcome_unknown',eventType:'execute',startedAt:expect.anything()});
        expect(q.where[0].connectionId).toEqual(In([9]));expect(q.where[1]).toMatchObject({connectionId:IsNull(),actorUserId:7});
        expect(result.filterOptions).toEqual({connections:[{slug:'work-mail',name:'Work Mail',providerSlug:'google-mail'}],providers:[{slug:'google-mail',name:'Google Mail'}]});
        expect(result.records[0]).not.toHaveProperty('accessToken');
    });
    it('filters by source and correlation ID, and names the agent',async()=>{
        const h=setup();const result=await h.service.findMany(25,0,{source:'agent',correlationId:'ah:chat-1:call_2'});
        for(const w of h.activities.findAndCount.mock.calls[0][0].where)expect(w).toMatchObject({source:'agent',correlationId:'ah:chat-1:call_2'});
        expect(result.records[0]).toMatchObject({agentId:8,agentSessionId:'chat-1',agentTitle:'Support agent'});
        for(const f of [{source:'other'},{correlationId:'a b'},{correlationId:''}])await expect(h.service.findMany(25,0,f)).rejects.toThrow();
    });
    it('does not allow an actor filter to override visibility of unassigned activity',async()=>{
        const h=setup();await h.service.findMany(25,0,{actorUserId:'42'});
        expect(h.activities.findAndCount.mock.calls[0][0].where).toEqual([{connectionId:In([9]),actorUserId:42}]);
    });
    it('allows actor filtering for wildcard auditors within the existing scope',async()=>{
        const h=setup(true);await h.service.findMany(25,0,{actorUserId:'42'});
        expect(h.activities.findAndCount.mock.calls[0][0].where).toEqual([{connectionId:In([9]),actorUserId:42},{connectionId:IsNull(),actorUserId:42}]);
    });
    it('rejects malformed resource filters, actor IDs and date ranges',async()=>{
        const h=setup();for(const f of [{providerSlug:'*'},{connectionSlug:'a--b'},{actorUserId:'0'},{status:'invalid'},{from:'2026-12-28T00:00:00Z',to:'2026-12-27T00:00:00Z'}])await expect(h.service.findMany(25,0,f)).rejects.toThrow();
        expect(h.activities.findAndCount).not.toHaveBeenCalled();
    });
    it('registers a custom read-only UI action beneath External Connections',()=>{
        const menu=metadata.menus.find(m=>m.name==='externalConnectionActivity-menu-item');
        expect(menu).toMatchObject({parentMenuItemUserKey:'externalConnections-menu-item',actionUserKey:'externalConnectionActivity-custom-hub-action'});
        expect(metadata.actions.find(a=>a.name===menu?.actionUserKey)).toMatchObject({type:'custom',customComponent:'/admin/core/solid-core/external-connection-activity/hub',modelUserKey:''});
    });
});
