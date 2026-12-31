import { executionAdapter } from './policy';
import { isPublicAddress } from './transport';
import { connectionAllowed, externalSlug, hasExternalPermission, providerAllowed, resourceSlugs } from '../../helpers/external-connection-permissions';

const req:any={connectionId:42,operation:'gmail.messages.list',query:{q:'is:unread',maxResults:20}};
describe('external execution policy',()=>{
    it('resolves an approved Gmail request and checks granted scopes',()=>{
        const a=executionAdapter('google'),r=a.resolve(req);
        expect(r.url.href).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages?q=is%3Aunread&maxResults=20');
        expect(r.operation.access).toBe('read');
        expect(a.allowsScopes(r.operation,'openid email')).toBe(false);
        expect(a.allowsScopes(r.operation,'https://www.googleapis.com/auth/gmail.readonly')).toBe(true);
    });
    const get=(id:unknown)=>executionAdapter('google').resolve({connectionId:42,operation:'gmail.messages.get',params:{id}} as any).url.href;
    const base='https://gmail.googleapis.com/gmail/v1/users/me/messages/';
    it.each([['18c2f0ab91','18c2f0ab91'],['AAMkAGI2TG93AAA=','AAMkAGI2TG93AAA%3D'],['next.js','next.js'],['.github','.github'],['a..b','a..b'],['a+b@c:d','a%2Bb%40c%3Ad'],[7,'7']])('encodes the parameter %p as one path segment',(id,expected)=>{
        expect(get(id)).toBe(base+expected);
    });
    it.each(['','.','..','...','a/b','../labels','%2e%2e','%2F','a?b','a#b','a\\b','a b','a\n','//evil.example','https://evil.example/x','x'.repeat(1025),1.5,NaN,null,undefined,true,{},['a']])('rejects the parameter %p',id=>{
        expect(()=>get(id)).toThrow('Invalid operation parameters');
    });
    it.each([undefined,{},{ID:'a'},{id:'a',userId:'other'},JSON.parse('{"__proto__":"a"}')])('requires exactly the parameters of the path: %j',params=>{
        expect(()=>executionAdapter('google').resolve({connectionId:42,operation:'gmail.messages.get',params} as any)).toThrow('Invalid operation parameters');
    });
    it.each([{api:'gmail'},{method:'GET'},{path:'/gmail/v1/users/me/messages'},{url:'https://evil.example'}])('rejects caller-supplied addressing %j',extra=>{
        expect(()=>executionAdapter('google').resolve({...req,...extra})).toThrow('Invalid external execution request');
    });
    it('rejects a body on operations that do not take one',()=>{
        expect(()=>executionAdapter('google').resolve({...req,body:{a:1}})).toThrow('Invalid JSON request body');
    });
    it('rejects cross-provider API, arbitrary headers, unknown operations and unknown providers',()=>{
        expect(()=>executionAdapter('github').resolve(req)).toThrow();
        expect(()=>executionAdapter('google').resolve({...req,headers:{Authorization:'Bearer x'}})).toThrow();
        expect(()=>executionAdapter('google').resolve({...req,query:{access_token:'x'}})).toThrow();
        expect(()=>executionAdapter('google').resolve({...req,operation:'gmail.messages.unknown'})).toThrow();
        expect(()=>executionAdapter('other').resolve(req)).toThrow();
        const send=executionAdapter('google').resolve({...req,query:undefined,operation:'gmail.messages.send',body:{raw:'abc'}});
        expect(send.operation.access).toBe('write');
        expect(executionAdapter('google').allowsScopes(send.operation,'https://www.googleapis.com/auth/gmail.readonly')).toBe(false);
        expect(executionAdapter('slack').resolve({connectionId:42,operation:'slack.auth.test'}).operation.access).toBe('read');
    });
    it.each(['127.0.0.1','169.254.169.254','10.0.0.1','192.168.1.1','100.64.1.2','::1','::ffff:127.0.0.1','fc00::1','fe80::1','2001:db8::1'])('blocks nonpublic address %s',ip=>expect(isPublicAddress(ip)).toBe(false));
    it('permits public IPs',()=>{expect(isPublicAddress('8.8.8.8')).toBe(true);expect(isPublicAddress('2607:f8b0:4005:805::200e')).toBe(true);});
});
describe('slug permissions',()=>{
    const actor:any={sub:1,permissions:['external-connection:provider:corporate-google:use','external-connection:connection:accounts-mail:consume:read','external-connection:personal:consume:read']};
    const shared:any={slug:'accounts-mail',ownershipType:'shared'};
    it('does not derive permission names from provider code, record IDs or names',()=>{
        expect(externalSlug('Accounts Gmail')).toBe('accounts-gmail');
        expect(()=>externalSlug('name','*')).toThrow();
        expect(providerAllowed(actor,{slug:'corporate-google',code:'google'} as any,'use')).toBe(true);
        expect(providerAllowed(actor,{slug:'google',code:'google'} as any,'use')).toBe(false);
        expect(connectionAllowed(actor,shared,'consume:read')).toBe(true);
        expect(connectionAllowed(actor,shared,'consume:write')).toBe(false);
        expect(connectionAllowed(actor,shared,'manage')).toBe(false);
        expect(resourceSlugs(actor,'connection',['consume:read'])).toEqual(['accounts-mail']);
    });
    it('never allows shared wildcard to consume other owners personal connections',()=>{
        const a:any={...actor,permissions:[...actor.permissions,'external-connection:connection:*:consume:read']};
        expect(connectionAllowed(a,{...shared,ownershipType:'personal',userId:2},'consume:read')).toBe(false);
        expect(connectionAllowed(a,{...shared,ownershipType:'personal',userId:1},'consume:read')).toBe(true);
        expect(hasExternalPermission(a,'connection','any-slug','consume:read')).toBe(true);
        expect(hasExternalPermission(a,'connection','any-slug','consume:write')).toBe(false);
    });
});
