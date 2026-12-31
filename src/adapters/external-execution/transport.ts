import axios from 'axios';
import { Agent } from 'https';
import { lookup } from 'dns';
import { BlockList, isIP } from 'net';
import { ResolvedExternalRequest } from './contracts';

const deny = new BlockList();
for (const [address, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.168.0.0',16],['192.88.99.0',24],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]] as [string,number][]) deny.addSubnet(address,bits,'ipv4');
const global6 = new BlockList(); global6.addSubnet('2000::',3,'ipv6');
for (const [address,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]] as [string,number][]) deny.addSubnet(address,bits,'ipv6');
export function isPublicAddress(ip: string) {
    const family = isIP(ip);
    return family === 4 ? !deny.check(ip,'ipv4') : family === 6 && global6.check(ip,'ipv6') && !deny.check(ip,'ipv6');
}
export async function sendExternalRequest(r: ResolvedExternalRequest, authentication: Record<string, string>) {
    // Resolve at socket creation and give the socket only checked addresses (no second DNS lookup).
    const agent = new Agent({ keepAlive: false, lookup: ((host: string, opts: any, cb: any) => {
        lookup(host, { all: true, verbatim: true }, (err, addresses) => {
            if (err || !addresses.length || addresses.some(a => !isPublicAddress(a.address))) return cb(new Error('External destination unavailable'));
            const usable = addresses.filter(a => !opts.family || opts.family === a.family);
            if (!usable.length) return cb(new Error('External destination unavailable'));
            return opts.all ? cb(null, usable) : cb(null, usable[0].address, usable[0].family);
        });
    }) as any });
    try {
        return await axios.request<string>({ url:r.url.href, method:r.operation.method, data:r.body,
            headers:{...r.headers, ...authentication}, timeout:r.timeoutMs, signal:AbortSignal.timeout(r.timeoutMs),
            maxRedirects:0, proxy:false, httpsAgent:agent, maxBodyLength:2*1024*1024, maxContentLength:5*1024*1024,
            responseType:'text', transformResponse:[x=>x], validateStatus:()=>true });
    } finally { agent.destroy(); }
}
