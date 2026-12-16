import { Body, Controller, ForbiddenException, Get, Headers, Param, Put, Query, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ActiveUser } from '../decorators/active-user.decorator';
import { ActiveUserData } from '../interfaces/active-user-data.interface';
import { AgentHubProcessManagerService } from '../services/agent-hub-process-manager.service';

/**
 * The Providers page (Agent → Providers): the CLI providers on the AgentHub server, whether each is installed and
 * signed in, and their settings. Passes the user's own SolidX login to the AgentHub manager, which checks it again;
 * changing settings is for admins only, here and in AgentHub.
 */
@ApiTags('Agent Hub')
@Controller('agent-provider')
export class AgentProviderController {
  constructor(private readonly manager: AgentHubProcessManagerService) {}

  private bearer(authorization?: string) {
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException();
    return authorization;
  }

  @ApiBearerAuth('jwt')
  @Get()
  listProviders(@Headers('authorization') authorization: string, @Query('forceRefresh') forceRefresh: string) {
    return this.manager.listProviders(this.bearer(authorization), forceRefresh === 'true');
  }

  @ApiBearerAuth('jwt')
  @Get(':providerId')
  getProvider(@Headers('authorization') authorization: string, @Param('providerId') providerId: string,
              @Query('forceRefresh') forceRefresh: string) {
    return this.manager.getProvider(this.bearer(authorization), providerId, forceRefresh === 'true');
  }

  @ApiBearerAuth('jwt')
  @Get(':providerId/models')
  getProviderModels(@Headers('authorization') authorization: string, @Param('providerId') providerId: string) {
    return this.manager.getProviderModels(this.bearer(authorization), providerId);
  }

  @ApiBearerAuth('jwt')
  @Get(':providerId/settings')
  getProviderSettings(@Headers('authorization') authorization: string, @Param('providerId') providerId: string) {
    return this.manager.getProviderSettings(this.bearer(authorization), providerId);
  }

  @ApiBearerAuth('jwt')
  @Put(':providerId/settings')
  saveProviderSettings(@Headers('authorization') authorization: string, @Param('providerId') providerId: string,
                       @Body() body: { enabled?: unknown; program_path?: unknown; config_dir?: unknown },
                       @ActiveUser() activeUser: ActiveUserData) {
    // Which program the server runs: admins only.
    if (!activeUser?.roles?.includes('Admin')) throw new ForbiddenException('Admin role required.');
    return this.manager.saveProviderSettings(this.bearer(authorization), providerId, {
      enabled: body?.enabled !== false,
      program_path: typeof body?.program_path === 'string' ? body.program_path : '',
      config_dir: typeof body?.config_dir === 'string' ? body.config_dir : '',
    });
  }
}
