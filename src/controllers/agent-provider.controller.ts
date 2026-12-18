import { BadRequestException, Body, Controller, Get, Headers, Param, Post, Put, Query, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AgentHubProcessManagerService } from '../services/agent-hub-process-manager.service';

const PROVIDER_ID_RE = /^[a-z0-9_-]{1,32}$/;

/**
 * The Providers page (Agent → Providers): the CLI providers on the AgentHub server, whether each is installed and
 * signed in, and their settings. Passes the user's own SolidX login to the AgentHub manager, which checks it and
 * AgentHub's admin role configuration directly; route access stays with SolidX's permission guard.
 */
@ApiTags('Agent Hub')
@Controller('agent-provider')
export class AgentProviderController {
  constructor(private readonly manager: AgentHubProcessManagerService) {}

  private credential(authorization?: string, apiKey?: string): Record<string, string> {
    const auth = authorization?.trim();
    if (auth?.startsWith('Bearer ') && auth.slice(7).trim()) return { Authorization: auth };
    const key = apiKey?.trim();
    if (key) return { 'solidx-api-key': key };
    throw new UnauthorizedException();
  }

  private validProviderId(providerId: string): string {
    if (typeof providerId !== 'string' || !PROVIDER_ID_RE.test(providerId)) {
      throw new BadRequestException('Unknown provider');
    }
    return providerId;
  }

  @ApiBearerAuth('jwt')
  @Get()
  listProviders(@Headers('authorization') authorization?: string, @Query('forceRefresh') forceRefresh?: string,
                @Headers('solidx-api-key') apiKey?: string) {
    return this.manager.listProviders(this.credential(authorization, apiKey), forceRefresh === 'true');
  }

  @ApiBearerAuth('jwt')
  @Get(':providerId')
  getProvider(@Headers('authorization') authorization: string | undefined, @Param('providerId') providerId: string,
              @Query('forceRefresh') forceRefresh?: string, @Headers('solidx-api-key') apiKey?: string) {
    return this.manager.getProvider(
      this.credential(authorization, apiKey),
      this.validProviderId(providerId),
      forceRefresh === 'true',
    );
  }

  @ApiBearerAuth('jwt')
  @Get(':providerId/models')
  getProviderModels(@Headers('authorization') authorization: string | undefined, @Param('providerId') providerId: string,
                    @Headers('solidx-api-key') apiKey?: string) {
    return this.manager.getProviderModels(this.credential(authorization, apiKey), this.validProviderId(providerId));
  }

  @ApiBearerAuth('jwt')
  @Get(':providerId/settings')
  getProviderSettings(@Headers('authorization') authorization: string | undefined, @Param('providerId') providerId: string,
                      @Headers('solidx-api-key') apiKey?: string) {
    return this.manager.getProviderSettings(this.credential(authorization, apiKey), this.validProviderId(providerId));
  }

  @ApiBearerAuth('jwt')
  @Put(':providerId/settings')
  saveProviderSettings(@Headers('authorization') authorization: string | undefined, @Param('providerId') providerId: string,
                       @Body() body: { enabled?: unknown; program_path?: unknown; config_dir?: unknown },
                       @Headers('solidx-api-key') apiKey?: string) {
    const id = this.validProviderId(providerId);
    // Forward only the fields sent: the list's on/off switch sends `enabled` alone, and AgentHub keeps the rest.
    const changes: { enabled?: boolean; program_path?: string; config_dir?: string } = {};
    if (typeof body?.enabled === 'boolean') changes.enabled = body.enabled;
    if (typeof body?.program_path === 'string') changes.program_path = body.program_path;
    if (typeof body?.config_dir === 'string') changes.config_dir = body.config_dir;
    return this.manager.saveProviderSettings(this.credential(authorization, apiKey), id, changes);
  }

  @ApiBearerAuth('jwt')
  @Get(':providerId/credentials')
  getProviderCredentials(@Headers('authorization') authorization: string | undefined, @Param('providerId') providerId: string,
                         @Headers('solidx-api-key') apiKey?: string) {
    return this.manager.getProviderCredentials(this.credential(authorization, apiKey), this.validProviderId(providerId));
  }

  @ApiBearerAuth('jwt')
  @Put(':providerId/credentials')
  saveProviderCredentials(@Headers('authorization') authorization: string | undefined, @Param('providerId') providerId: string,
                          @Body() body: { method?: unknown; keys?: unknown }, @Headers('solidx-api-key') apiKey?: string) {
    // API keys for the CLIs on the AgentHub server: passed on to AgentHub (which checks admin), never stored or logged here.
    const id = this.validProviderId(providerId);
    const cred = this.credential(authorization, apiKey);
    const change: { method?: 'account' | 'api_key'; keys?: Record<string, string | null> } = {};
    if (body?.method === 'account' || body?.method === 'api_key') change.method = body.method;
    else if (body?.method !== undefined) throw new BadRequestException('method must be account or api_key.');
    if (body?.keys !== undefined) {
      const keys = body.keys;
      if (!keys || typeof keys !== 'object' || Array.isArray(keys)
          || !Object.values(keys).every(v => v === null || typeof v === 'string')) {
        throw new BadRequestException('keys must map each key name to a key, or to null to remove it.');
      }
      change.keys = keys as Record<string, string | null>;
    }
    return this.manager.saveProviderCredentials(cred, id, change);
  }

  @ApiBearerAuth('jwt')
  @Get(':providerId/install')
  getProviderInstall(@Headers('authorization') authorization: string | undefined, @Param('providerId') providerId: string,
                     @Headers('solidx-api-key') apiKey?: string) {
    return this.manager.getProviderInstall(this.credential(authorization, apiKey), this.validProviderId(providerId));
  }

  @ApiBearerAuth('jwt')
  @Post(':providerId/install')
  startProviderInstall(@Headers('authorization') authorization: string | undefined, @Param('providerId') providerId: string,
                       @Headers('solidx-api-key') apiKey?: string) {
    return this.manager.startProviderInstall(this.credential(authorization, apiKey), this.validProviderId(providerId));
  }

  @ApiBearerAuth('jwt')
  @Post(':providerId/install/cancel')
  cancelProviderInstall(@Headers('authorization') authorization: string | undefined, @Param('providerId') providerId: string,
                        @Headers('solidx-api-key') apiKey?: string) {
    return this.manager.cancelProviderInstall(this.credential(authorization, apiKey), this.validProviderId(providerId));
  }
}
