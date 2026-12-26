import { executionAdapter } from './policy';
import { isPublicAddress } from './transport';
import { connectionAllowed, externalSlug, hasExternalPermission, providerAllowed, resourceSlugs } from '../../helpers/external-connection-permissions';

const req:any={connectionId:42,api:'gmail',method:'GET',path:'/gmail/v1/users/me/messages',query:{q:'is:unread',maxResults:20}};
describe('external execution policy',()=>{
    it('resolves an approved Gmail request and checks granted scopes',()=>{
        const a=executionAdapter('google'),r=a.resolve(req);
        expect(r.url.href).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages?q=is%3Aunread&maxResults=20');
        expect(r.operation.access).toBe('read');
        expect(a.allowsScopes(r.operation,'openid email')).toBe(false);
        expect(a.allowsScopes(r.operation,'https://www.googleapis.com/auth/gmail.readonly')).toBe(true);
    });
    it.each(['https://evil.example/x','//evil.example/x','/gmail/v1/users/me/../messages','/gmail/v1/users/me/%2e%2e/messages','/gmail/v1/users/other/messages','/gmail/v1/users/me/messages?access_token=foo'])('rejects path %s',path=>{
        expect(()=>executionAdapter('google').resolve({...req,path})).toThrow();
    });
    it('rejects cross-provider API, arbitrary headers, mutations via read operation and unknown providers',()=>{
        expect(()=>executionAdapter('github').resolve(req)).toThrow();
        expect(()=>executionAdapter('google').resolve({...req,headers:{Authorization:'Bearer x'}})).toThrow();
        expect(()=>executionAdapter('google').resolve({...req,query:{access_token:'x'}})).toThrow();
        expect(()=>executionAdapter('google').resolve({...req,method:'POST'})).toThrow();
        expect(()=>executionAdapter('other').resolve(req)).toThrow();
        const send=executionAdapter('google').resolve({...req,query:undefined,path:'/gmail/v1/users/me/messages/send',method:'POST',body:{raw:'abc'}});
        expect(send.operation.access).toBe('write');
        expect(executionAdapter('google').allowsScopes(send.operation,'https://www.googleapis.com/auth/gmail.readonly')).toBe(false);
        expect(executionAdapter('slack').resolve({connectionId:42,api:'slack',method:'POST',path:'/api/auth.test'}).operation.access).toBe('read');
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
