import { Controller, Post, Body, Param, UploadedFiles, UseInterceptors, Put, Get, Query, Delete, Patch, ParseIntPipe, Headers, UnauthorizedException, Header, ForbiddenException, BadRequestException } from '@nestjs/common';
import { AnyFilesInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AgentSessionService, SessionCancellationQuery } from '../services/agent-session.service';
import { CreateAgentSessionDto } from '../dtos/create-agent-session.dto';
import { UpdateAgentSessionDto } from '../dtos/update-agent-session.dto';
import { ShowSoftDeleted } from '../enums/show-soft-deleted.enum';
import { ActiveUser } from '../decorators/active-user.decorator';
import { ActiveUserData } from '../interfaces/active-user-data.interface';
import { AgentHubProcessManagerService } from '../services/agent-hub-process-manager.service';

@ApiTags('Agent Hub')
@Controller('agent-session')
export class AgentSessionController {
  constructor(private readonly service: AgentSessionService, private readonly manager: AgentHubProcessManagerService) {}

  private bearer(authorization?: string) {
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException();
    return authorization;
  }

  private ensureAdmin(activeUser: ActiveUserData) {
    if (!activeUser?.roles?.includes('Admin')) throw new ForbiddenException('Admin role required.');
  }

  @ApiBearerAuth('jwt')
  @Get('old-data/:agentId')
  previewOldData(@Param('agentId', ParseIntPipe) agentId: number, @Query('olderThanDays') olderThanDays: string,
                 @ActiveUser() activeUser: ActiveUserData) {
    this.ensureAdmin(activeUser);
    return this.service.previewOldData(agentId, olderThanDays == null ? null : Number(olderThanDays));
  }

  @ApiBearerAuth('jwt')
  @Post('old-data/:agentId')
  deleteOldData(@Param('agentId', ParseIntPipe) agentId: number, @Query('olderThanDays') olderThanDays: string,
                @ActiveUser() activeUser: ActiveUserData) {
    this.ensureAdmin(activeUser);
    return this.service.deleteOldData(agentId, olderThanDays == null ? null : Number(olderThanDays));
  }

  @ApiBearerAuth('jwt')
  @Post('cancel-selected')
  async cancelSelected(@Body() body: { ids?: unknown }, @Headers('authorization') authorization: string,
                       @ActiveUser() activeUser: ActiveUserData) {
    this.ensureAdmin(activeUser);
    if (!Array.isArray(body?.ids) || body.ids.length === 0 || body.ids.length > 2000 ||
        body.ids.some((id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)) {
      throw new BadRequestException('ids must contain between 1 and 2000 positive integer session IDs.');
    }
    const ids = [...new Set(body.ids as number[])];
    const sessionIds = await this.service.getCancellableAgentHubSessionIds(ids);
    const runtimeResult = sessionIds.length
      ? await this.manager.cancelSelectedJobSessions(this.bearer(authorization), sessionIds)
      : { cancelled: 0 };
    return { requested: ids.length, cancelled: runtimeResult.cancelled, skipped: ids.length - runtimeResult.cancelled };
  }

  @ApiBearerAuth('jwt')
  @Post('cancel-matching/preview')
  previewMatchingCancellation(@Body() body: SessionCancellationQuery, @ActiveUser() activeUser: ActiveUserData) {
    this.ensureAdmin(activeUser);
    return this.service.previewMatchingCancellation(body, activeUser);
  }

  @ApiBearerAuth('jwt')
  @Post('cancel-matching')
  cancelMatching(@Body() body: SessionCancellationQuery, @Headers('authorization') authorization: string,
                 @ActiveUser() activeUser: ActiveUserData) {
    this.ensureAdmin(activeUser);
    const bearer = this.bearer(authorization);
    return this.service.cancelMatchingSessions(body, activeUser,
      (sessionIds) => this.manager.cancelSelectedJobSessions(bearer, sessionIds));
  }

  @ApiBearerAuth('jwt')
  @Get('inbox')
  listInbox(@Headers('authorization') authorization: string, @Query('review') review: string,
            @Query('offset') offset: string, @Query('limit') limit: string,
            @Query('agent') agent: string, @Query('hostRefId') hostRefId: string,
            @Query('sessionId') sessionId: string, @Query('status') status: string, @Query('jobStatus') jobStatus: string,
            @Query('trigger') trigger: string, @Query('runtime') runtime: string,
            @Query('startedFrom') startedFrom: string, @Query('startedTo') startedTo: string,
            @Query('q') search: string, @Query('sort') sort: string) {
    const start = Number(offset);
    const pageSize = Number(limit);
    return this.manager.listJobSessions(this.bearer(authorization), {
      review: review === 'true',
      offset: Number.isSafeInteger(start) && start > 0 ? start : 0,
      limit: Number.isSafeInteger(pageSize) && pageSize > 0 ? Math.min(pageSize, 100) : 25,
      agent: agent?.trim() || undefined,
      hostRefId: hostRefId?.trim() || undefined,
      sessionId: sessionId?.trim() || undefined,
      status: status?.trim() || undefined,
      jobStatus: jobStatus?.trim() || undefined,
      trigger: trigger?.trim() || undefined,
      runtime: runtime?.trim() || undefined,
      startedFrom: startedFrom?.trim() || undefined,
      startedTo: startedTo?.trim() || undefined,
      search: search?.trim() || undefined,
      sort: sort?.trim() || undefined,
    });
  }

  @ApiBearerAuth('jwt')
  @Post('inbox/cancel-selected')
  cancelQueuedInboxJobs(@Body() body: { jobIds?: unknown }, @Headers('authorization') authorization: string) {
    if (!Array.isArray(body?.jobIds) || body.jobIds.length === 0 || body.jobIds.length > 2000 ||
        body.jobIds.some((id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)) {
      throw new BadRequestException('jobIds must contain between 1 and 2000 positive integer job IDs.');
    }
    return this.manager.cancelSelectedQueuedJobs(this.bearer(authorization), [...new Set(body.jobIds as number[])]);
  }

  @ApiBearerAuth('jwt')
  @Get('inbox/:sessionId')
  getInboxRun(@Headers('authorization') authorization: string, @Param('sessionId') sessionId: string) {
    return this.manager.getJobSession(this.bearer(authorization), sessionId);
  }

  @ApiBearerAuth('jwt')
  @Header('Cache-Control', 'no-store')
  @Post('inbox/:sessionId/connect')
  connectInboxRun(@Headers('authorization') authorization: string, @Param('sessionId') sessionId: string) {
    return this.manager.connectJobSession(this.bearer(authorization), sessionId);
  }

  @ApiBearerAuth('jwt')
  @Post('inbox/:sessionId/requests/:requestId/answer')
  answerInboxRun(@Headers('authorization') authorization: string, @Param('sessionId') sessionId: string,
                 @Param('requestId', ParseIntPipe) requestId: number, @Body() answer: unknown) {
    return this.manager.answerJobSession(this.bearer(authorization), sessionId, requestId, answer);
  }

  @ApiBearerAuth('jwt')
  @Post('inbox/:sessionId/messages')
  messageInboxRun(@Headers('authorization') authorization: string, @Param('sessionId') sessionId: string,
                  @Body('text') text: string) {
    return this.manager.messageJobSession(this.bearer(authorization), sessionId, text);
  }

  @ApiBearerAuth('jwt')
  @Post('inbox/:sessionId/cancel')
  cancelInboxRun(@Headers('authorization') authorization: string, @Param('sessionId') sessionId: string) {
    return this.manager.cancelJobSession(this.bearer(authorization), sessionId);
  }

  @ApiBearerAuth("jwt")
  @Post()
  @UseInterceptors(AnyFilesInterceptor())
  create(@Body() createDto: CreateAgentSessionDto, @UploadedFiles() files: Array<Express.Multer.File>) {
    return this.service.create(createDto, files);
  }

  @ApiBearerAuth("jwt")
  @Post('/bulk')
  @UseInterceptors(AnyFilesInterceptor())
  insertMany(@Body() createDtos: CreateAgentSessionDto[], @UploadedFiles() filesArray: Express.Multer.File[][] = []) {
    return this.service.insertMany(createDtos, filesArray);
  }


  @ApiBearerAuth("jwt")
  @Put(':id')
  @UseInterceptors(AnyFilesInterceptor())
  update(@Param('id') id: number, @Body() updateDto: UpdateAgentSessionDto, @UploadedFiles() files: Array<Express.Multer.File>) {
    return this.service.update(id, updateDto, files);
  }

  @ApiBearerAuth("jwt")
  @Patch(':id')
  @UseInterceptors(AnyFilesInterceptor())
  partialUpdate(@Param('id') id: number, @Body() updateDto: UpdateAgentSessionDto, @UploadedFiles() files: Array<Express.Multer.File>) {
    return this.service.update(id, updateDto, files, true);
  }

  @ApiBearerAuth("jwt")
  @Post('/bulk-recover')
  async recoverMany(@Body() ids: number[]) {
    return this.service.recoverMany(ids);
  }

  @ApiBearerAuth("jwt")
  @Get('/recover/:id')
  async recover(@Param('id') id: number) {
    return this.service.recover(id);
  }
    
  @ApiBearerAuth("jwt")
  @ApiQuery({ name: 'showSoftDeleted', required: false, enum: ShowSoftDeleted })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'offset', required: false, type: Number })
  @ApiQuery({ name: 'fields', required: false, type: Array })
  @ApiQuery({ name: 'sort', required: false, type: Array }) 
  @ApiQuery({ name: 'groupBy', required: false, type: Array })
  @ApiQuery({ name: 'populate', required: false, type: Array })
  @ApiQuery({ name: 'populateMedia', required: false, type: Array })
  @ApiQuery({ name: 'filters', required: false, type: Array })

  @Get()
  async findMany(@Query() query: any) { 
    return this.service.find(query);  
  }

  @ApiBearerAuth("jwt")
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'page_size', required: false, type: Number })
  @Get(':id/messages')
  async messages(
    @Param('id', ParseIntPipe) id: number,
    @Query('page') page: string,
    @Query('page_size') pageSize: string,
    @ActiveUser() activeUser: ActiveUserData,
  ) {
    return this.service.getMessages(id, Number(page) || 1, Number(pageSize) || 50, activeUser);
  }

  @ApiBearerAuth("jwt")
  @Get(':id')
  async findOne(@Param('id') id: string, @Query() query: any) {
    return this.service.findOne(+id, query);
  }

  @ApiBearerAuth("jwt")
  @Delete('/bulk')
  async deleteMany(@Body() ids: number[]) {
    return this.service.deleteMany(ids);
  }

  @ApiBearerAuth("jwt")
  @Delete(':id')
  async delete(@Param('id') id: number) {
    return this.service.delete(id);
  }



}
