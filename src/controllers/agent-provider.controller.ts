import { Body, Controller, ForbiddenException, Get, Headers, Param, Post, Put, Query, UnauthorizedException } from '@nestjs/common';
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

  private ensureAdmin(activeUser: ActiveUserData) {
    if (!activeUser?.roles?.includes('Admin')) throw new ForbiddenException('Admin role required.');
  }

  /** "Refresh all" / "Check again" start the CLIs on the AgentHub server: admins only. Others get what is known. */
  private forced(forceRefresh: string, activeUser: ActiveUserData) {
    return forceRefresh === 'true' && !!activeUser?.roles?.includes('Admin');
  }

  @ApiBearerAuth('jwt')
  @Get()
  listProviders(@Headers('authorization') authorization: string, @Query('forceRefresh') forceRefresh: string,
                @ActiveUser() activeUser: ActiveUserData) {
    return this.manager.listProviders(this.bearer(authorization), this.forced(forceRefresh, activeUser));
  }

  @ApiBearerAuth('jwt')
  @Get(':providerId')
  getProvider(@Headers('authorization') authorization: string, @Param('providerId') providerId: string,
              @Query('forceRefresh') forceRefresh: string, @ActiveUser() activeUser: ActiveUserData) {
    return this.manager.getProvider(this.bearer(authorization), providerId, this.forced(forceRefresh, activeUser));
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
    this.ensureAdmin(activeUser);
    // Forward only the fields sent: the list's on/off switch sends `enabled` alone, and AgentHub keeps the rest.
    const changes: { enabled?: boolean; program_path?: string; config_dir?: string } = {};
    if (typeof body?.enabled === 'boolean') changes.enabled = body.enabled;
    if (typeof body?.program_path === 'string') changes.program_path = body.program_path;
    if (typeof body?.config_dir === 'string') changes.config_dir = body.config_dir;
    return this.manager.saveProviderSettings(this.bearer(authorization), providerId, changes);
  }

  @ApiBearerAuth('jwt')
  @Get(':providerId/install')
  getProviderInstall(@Headers('authorization') authorization: string, @Param('providerId') providerId: string) {
    return this.manager.getProviderInstall(this.bearer(authorization), providerId);
  }

  @ApiBearerAuth('jwt')
  @Post(':providerId/install')
  startProviderInstall(@Headers('authorization') authorization: string, @Param('providerId') providerId: string,
                       @ActiveUser() activeUser: ActiveUserData) {
    // Runs the vendor's install script on the AgentHub server: admins only.
    this.ensureAdmin(activeUser);
    return this.manager.startProviderInstall(this.bearer(authorization), providerId);
  }

  @ApiBearerAuth('jwt')
  @Post(':providerId/install/cancel')
  cancelProviderInstall(@Headers('authorization') authorization: string, @Param('providerId') providerId: string,
                        @ActiveUser() activeUser: ActiveUserData) {
    this.ensureAdmin(activeUser);
    return this.manager.cancelProviderInstall(this.bearer(authorization), providerId);
  }
}
