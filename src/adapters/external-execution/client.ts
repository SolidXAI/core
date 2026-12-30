import { ExternalAvailableConnectionFilters, ExternalAvailableConnectionsResponse, ExternalExecutionRequest, ExternalExecutionResponse } from './contracts';

/** REST SDK. Supplies SolidX authentication only; never external credentials. */
export class ExternalConnectionClient {
    constructor(private readonly baseUrl:string,private readonly authentication:()=>Promise<{authorization:string}|{'solidx-api-key':string}>|{authorization:string}|{'solidx-api-key':string}){}
    private async request<T>(path:string,body?:unknown):Promise<T>{
        const response=await fetch(this.baseUrl.replace(/\/$/,'')+'/api/external-connection-execution/'+path,{
            method:body===undefined?'GET':'POST',headers:{...await this.authentication(),'Content-Type':'application/json'}, 
            ...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',
        });
        if(!response.ok)throw new Error('SolidX external execution API: HTTP '+response.status);
        const payload=await response.json();return payload.data as T;
    }
    execute<T=unknown>(request:ExternalExecutionRequest):Promise<ExternalExecutionResponse<T>>{
        const {connectionId,...body}=request;
        if(!Number.isSafeInteger(connectionId)||connectionId<=0)throw new Error('Invalid connection ID');
        return this.request(connectionId+'/execute',body);
    }
    availableConnections(limit=25,offset=0,filters:ExternalAvailableConnectionFilters={}){
        const query=new URLSearchParams({limit:String(limit),offset:String(offset)});
        for(const [key,value] of Object.entries(filters))if(value!==undefined)query.set(key,String(value));
        return this.request<ExternalAvailableConnectionsResponse>('available-connections?'+query);
    }
}
