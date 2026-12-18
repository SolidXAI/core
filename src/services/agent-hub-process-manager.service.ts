import { BadGatewayException, ConflictException, HttpException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { SettingService } from './setting.service';

const PROVIDER_CHECK_TIMEOUT_MS = 120_000;
export type ManagerCredential = string | Record<string, string>;

/** Host-to-host API client for the AgentHub runtime manager control plane. */
@Injectable()
export class AgentHubProcessManagerService {
  constructor(
    private readonly httpService: HttpService,
    private readonly settingService: SettingService,
  ) {}

  private getBaseUrl(): string {
    const enabled = this.settingService.getConfigValue<any>('solidxAgentHubEnabled');
    if (enabled !== true && enabled !== 'true') {
      throw new ServiceUnavailableException('AgentHub integration is disabled.');
    }
    const configured = this.settingService.getConfigValue<any>('solidxAgentHubBackendUrl');
    if (typeof configured !== 'string' || !configured.trim()) {
      throw new ServiceUnavailableException('AgentHub manager URL is not configured.');
    }
    const base = configured.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) {
      throw new ServiceUnavailableException('AgentHub manager URL must use HTTP or HTTPS.');
    }
    return base;
  }

  private async request<T>(method: 'GET' | 'POST' | 'PUT', path: string, credential: ManagerCredential, data?: unknown, timeout = 15000): Promise<T> {
    const headers = typeof credential === 'string' ? { Authorization: credential } : credential;
    try {
      const response = await this.httpService.axiosRef.request<T>({
        url: `${this.getBaseUrl()}${path}`,
        method,
        headers,
        data,
        timeout,
      });
      return response.data;
    } catch (error: any) {
      if (error instanceof HttpException) throw error;
      const status = error?.response?.status;
      const detail = error?.response?.data?.detail ?? error?.response?.data?.message;
      if ([400, 401, 403, 404, 409, 422, 429, 503].includes(status)) {
        throw new HttpException(typeof detail === 'string' ? detail : 'AgentHub request failed.', status);
      }
      throw new BadGatewayException(detail || `AgentHub manager request failed${status ? ` (${status})` : ''}.`);
    }
  }

  /** Re-runs AgentHub's built-in catalog seed, so a module installed since AgentHub started gets its tools, skills
   *  and agents without a restart. Returns null when this project does not use AgentHub. */
  async reseedCatalog(authorization: string): Promise<Record<string, number> | null> {
    const enabled = this.settingService.getConfigValue<any>('solidxAgentHubEnabled');
    const url = this.settingService.getConfigValue<any>('solidxAgentHubBackendUrl');
    if ((enabled !== true && enabled !== 'true') || typeof url !== 'string' || !url.trim()) return null;
    return this.request('POST', '/api/catalog/reseed', authorization);
  }

  // ---- the Providers page: CLI providers on the AgentHub server. Checking them starts each CLI: allow time. ----

  listProviders(credential: ManagerCredential, forceRefresh: boolean): Promise<any> {
    return this.request('GET', `/api/providers?force_refresh=${forceRefresh}`, credential, undefined, PROVIDER_CHECK_TIMEOUT_MS);
  }

  getProvider(credential: ManagerCredential, providerId: string, forceRefresh: boolean): Promise<any> {
    return this.request('GET', `/api/providers/${encodeURIComponent(providerId)}?force_refresh=${forceRefresh}`,
      credential, undefined, PROVIDER_CHECK_TIMEOUT_MS);
  }

  getProviderModels(credential: ManagerCredential, providerId: string): Promise<any> {
    return this.request('GET', `/api/providers/${encodeURIComponent(providerId)}/models`, credential, undefined, PROVIDER_CHECK_TIMEOUT_MS);
  }

  getProviderSettings(credential: ManagerCredential, providerId: string): Promise<any> {
    return this.request('GET', `/api/providers/${encodeURIComponent(providerId)}/settings`, credential);
  }

  /** AgentHub itself refuses this unless the caller is an AgentHub admin. */
  saveProviderSettings(credential: ManagerCredential, providerId: string, settings: { enabled?: boolean; program_path?: string; config_dir?: string }): Promise<any> {
    return this.request('PUT', `/api/providers/${encodeURIComponent(providerId)}/settings`, credential, settings);
  }

  /** How a provider signs in (its account, or API keys) and a masked hint of each saved key: never the key itself. */
  getProviderCredentials(credential: ManagerCredential, providerId: string): Promise<any> {
    return this.request('GET', `/api/providers/${encodeURIComponent(providerId)}/credentials`, credential);
  }

  /** AgentHub keeps the keys encrypted in ss_setting and refuses this unless the caller is an AgentHub admin. */
  saveProviderCredentials(credential: ManagerCredential, providerId: string,
                          change: { method?: 'account' | 'api_key'; keys?: Record<string, string | null> }): Promise<any> {
    return this.request('PUT', `/api/providers/${encodeURIComponent(providerId)}/credentials`, credential, change);
  }

  getProviderInstall(credential: ManagerCredential, providerId: string): Promise<any> {
    return this.request('GET', `/api/providers/${encodeURIComponent(providerId)}/install`, credential);
  }

  /** Runs the vendor's install script on the AgentHub server in the background; AgentHub refuses it unless the
   *  caller is an AgentHub admin. */
  startProviderInstall(credential: ManagerCredential, providerId: string): Promise<any> {
    return this.request('POST', `/api/providers/${encodeURIComponent(providerId)}/install`, credential);
  }

  cancelProviderInstall(credential: ManagerCredential, providerId: string): Promise<any> {
    return this.request('POST', `/api/providers/${encodeURIComponent(providerId)}/install/cancel`, credential);
  }

  listProcesses(authorization: string): Promise<any[]> {
    return this.request('GET', '/api/processes', authorization);
  }

  listJobSessions(authorization: string, filters: {
    review: boolean; offset: number; limit: number; agent?: string; hostRefId?: string; sessionId?: string; status?: string; jobStatus?: string;
    trigger?: string; runtime?: string; startedFrom?: string; startedTo?: string; search?: string; sort?: string;
  }) {
    const query = new URLSearchParams({
      review: String(filters.review), offset: String(filters.offset), limit: String(filters.limit),
    });
    for (const key of ['agent', 'hostRefId', 'sessionId', 'status', 'jobStatus', 'trigger', 'runtime', 'startedFrom', 'startedTo', 'search', 'sort'] as const) {
      const value = filters[key];
      if (value) query.set(key, value);
    }
    return this.request('GET', `/api/job-sessions?${query.toString()}`, authorization);
  }

  getJobSession(authorization: string, sessionId: string) {
    return this.request('GET', `/api/job-sessions/${encodeURIComponent(sessionId)}`, authorization);
  }

  connectJobSession(authorization: string, sessionId: string) {
    return this.request('POST', `/api/job-sessions/${encodeURIComponent(sessionId)}/connect`, authorization);
  }

  answerJobSession(authorization: string, sessionId: string, requestId: number, answer: unknown) {
    return this.request('POST', `/api/job-sessions/${encodeURIComponent(sessionId)}/requests/${requestId}/answer`,
      authorization, answer);
  }

  messageJobSession(authorization: string, sessionId: string, text: string) {
    return this.request('POST', `/api/job-sessions/${encodeURIComponent(sessionId)}/messages`, authorization, { text });
  }

  cancelJobSession(authorization: string, sessionId: string) {
    return this.request('POST', `/api/job-sessions/${encodeURIComponent(sessionId)}/cancel`, authorization);
  }

  cancelSelectedQueuedJobs(authorization: string, jobIds: number[]) {
    return this.request<{ requested: number; cancelled: number; skipped: number }>(
      'POST', '/api/jobs/cancel-selected', authorization, { jobIds },
    );
  }

  cancelSelectedJobSessions(authorization: string, sessionIds: string[]) {
    return this.request<{ requested: number; cancelled: number; skipped: number }>(
      'POST', '/api/job-sessions/cancel-selected', authorization, { sessionIds },
    );
  }

  async stopProcess(processId: string, authorization: string): Promise<{ status: string }> {
    const processes = await this.listProcesses(authorization);
    const process = processes.find((item) => String(item.id) === processId);
    if (!process) throw new NotFoundException('Runtime process was not found.');
    if (process.status !== 'ready') {
      throw new ConflictException(`Only a ready process can be stopped (current status: ${process.status}).`);
    }
    return this.request('POST', `/api/processes/${encodeURIComponent(processId)}/stop`, authorization);
  }

  restartAgent(agentId: number, authorization: string): Promise<{ id: string; status: string }> {
    return this.request('POST', `/api/agents/${agentId}/restart`, authorization);
  }

  async restartProcess(processId: string, agentId: number, authorization: string): Promise<{ id: string; status: string }> {
    const processes = await this.listProcesses(authorization);
    const process = processes.find((item) => String(item.id) === processId);
    if (!process) throw new NotFoundException('Runtime process was not found.');
    if (process.status !== 'ready') {
      throw new ConflictException(`Only a ready process can restart its agent (current status: ${process.status}).`);
    }
    if (Number(process.agentId) !== agentId) {
      throw new ConflictException('The process is no longer linked to this agent.');
    }
    return this.request('POST', `/api/processes/${encodeURIComponent(processId)}/restart`, authorization);
  }
}
