import { BadGatewayException, BadRequestException, ForbiddenException, GatewayTimeoutException, HttpException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { AgentChatTokenDto } from '../dtos/agent-chat-token.dto';
import { ActiveUserData } from '../interfaces/active-user-data.interface';
import { ApiKeyService } from './api-key.service';
import { SettingService } from './setting.service';

/** Exchange the caller's own default key server-to-server. AgentHub enforces agent role access. */
@Injectable()
export class AgentChatService {
    constructor(
        private readonly apiKeys: ApiKeyService,
        private readonly settings: SettingService,
        private readonly http: HttpService,
    ) {}

    async createToken(body: AgentChatTokenDto, user: ActiveUserData) {
        if (body.runtime !== undefined && body.runtime !== 'agentHub') throw new BadRequestException('Only AgentHub is supported');
        if (body.agentId === undefined && !body.agentName?.trim()) {
            throw new BadRequestException('Provide agentId or agentName');
        }
        const enabled = this.settings.getConfigValue<boolean | string>('solidxAgentHubEnabled');
        if (enabled !== true && enabled !== 'true') throw new ServiceUnavailableException('AgentHub integration is disabled');
        const configured = this.settings.getConfigValue<string>('solidxAgentHubBackendUrl');
        let base: URL;
        try {
            base = new URL(configured);
            if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error();
        } catch {
            throw new ServiceUnavailableException('Agent chat backend URL is not configured correctly');
        }
        const apiKey = await this.apiKeys.getDefaultKey(user.sub);
        try {
            const { data } = await this.http.axiosRef.post(
                `${base.toString().replace(/\/+$/, '')}/api/agent/api-keys/embedded/me`,
                { apiKey, ...(body.agentId !== undefined ? { agentId: body.agentId } : {}),
                    ...(body.agentName ? { agentName: body.agentName } : {}) },
                { timeout: 20000, maxRedirects: 0 },
            );
            // No externalUserId: the key already identifies this Solid user and preserves their history.
            if (typeof data?.agentToken !== 'string' || !data.agentToken
                || !this.validUrl(data.httpUrl, ['http:', 'https:']) || !this.validUrl(data.wsUrl, ['ws:', 'wss:'])) {
                throw new BadGatewayException('Agent runtime returned an invalid token response');
            }
            return { agentToken: data.agentToken, httpUrl: data.httpUrl, wsUrl: data.wsUrl,
                user: { id: user.sub, username: user.username },
                // What the chat asks for before it starts. An older runtime does not send it.
                ...(Array.isArray(data.requiredInputs) ? { requiredInputs: data.requiredInputs } : {}) };
        } catch (error: any) {
            if (error instanceof HttpException) throw error;
            if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') {
                throw new GatewayTimeoutException('Agent token exchange timed out');
            }
            if (!error?.response) throw new ServiceUnavailableException('Could not connect to the agent runtime');
            // Never relay upstream bodies: validation errors may echo the decrypted key.
            if (error.response.status === 403 && error.response.data?.detail === 'Agent role is required') {
                throw new ForbiddenException({
                    message: "You do not have an assigned role for this agent. In the agent editor's Roles tab, assign a role your account belongs to, save and activate the agent, then retry.",
                    reason: 'AGENT_ROLE_REQUIRED',
                });
            }
            if (error.response.status === 503 && error.response.data?.detail === 'Worker is starting') {
                throw new ServiceUnavailableException('Worker is starting');
            }
            throw new BadGatewayException('Agent runtime rejected the token exchange');
        }
    }

    private validUrl(value: unknown, protocols: string[]): boolean {
        try { return typeof value === 'string' && protocols.includes(new URL(value).protocol); }
        catch { return false; }
    }
}
