import { Body, Controller, Get, Header, Headers, HttpCode, Param, ParseIntPipe, Post, Query, UseGuards, UseInterceptors, BadRequestException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ExternalConnectionExecutionService } from '../services/external-connection-execution.service';
import { ExternalAvailableConnectionFilters, ExternalExecutionRequest } from '../adapters/external-execution/contracts';
import { ExternalConnectionErrorInterceptor } from '../interceptors/external-connection-error.interceptor';
import { ExternalConnectionAccessGuard } from '../guards/external-connection-access.guard';

@ApiTags('External Connections')
@ApiBearerAuth('jwt')
@UseInterceptors(ExternalConnectionErrorInterceptor)
@UseGuards(ExternalConnectionAccessGuard)
@Controller('external-connection-execution')
export class ExternalConnectionExecutionController {
    constructor(private readonly service:ExternalConnectionExecutionService){}
    @Post(':connectionId/execute')
    @HttpCode(200)
    @Header('Cache-Control','no-store')
    execute(@Param('connectionId',ParseIntPipe) connectionId:number,@Body() body:Omit<ExternalExecutionRequest,'connectionId'>,@Headers('x-agenthub-session-id') agentSessionId?:string) {
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.prototype.hasOwnProperty.call(body,'connectionId')) throw new BadRequestException('Invalid execution body');
        return this.service.execute({...body,connectionId},'api',agentSessionId);
    }
    @Get('available-connections')
    @Header('Cache-Control','no-store')
    availableConnections(@Query('limit') limit?:string,@Query('offset') offset?:string,@Query('id') id?:string,@Query('slug') slug?:string,
        @Query('providerSlug') providerSlug?:string,@Query('providerCode') providerCode?:string,@Query('ownershipType') ownershipType?:ExternalAvailableConnectionFilters['ownershipType']) {
        return this.service.availableConnections(limit===undefined?25:Number(limit),offset===undefined?0:Number(offset),
            {id:id===undefined?undefined:Number(id),slug,providerSlug,providerCode,ownershipType});
    }
}
