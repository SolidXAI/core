import { Controller, Get, Header, Param, ParseIntPipe, Query, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ExternalConnectionActivityService } from '../services/external-connection-activity.service';
import { ExternalConnectionErrorInterceptor } from '../interceptors/external-connection-error.interceptor';
import { ExternalConnectionAccessGuard } from '../guards/external-connection-access.guard';

@ApiTags('External Connections')
@ApiBearerAuth('jwt')
@UseInterceptors(ExternalConnectionErrorInterceptor)
@UseGuards(ExternalConnectionAccessGuard)
@Controller('external-connection-activity')
export class ExternalConnectionActivityController {
    constructor(private readonly service:ExternalConnectionActivityService){}
    @Get()
    @Header('Cache-Control','no-store')
    findMany(@Query('limit') limit?:string,@Query('offset') offset?:string,@Query('connectionSlug') connectionSlug?:string, @Query('providerSlug') providerSlug?:string, @Query('status') status?:string, @Query('eventType') eventType?:string, @Query('actorUserId') actorUserId?:string, @Query('from') from?:string, @Query('to') to?:string,
        @Query('source') source?:string, @Query('correlationId') correlationId?:string) {
        return this.service.findMany(limit===undefined?25:Number(limit),offset===undefined?0:Number(offset),{connectionSlug,providerSlug,status,eventType,actorUserId,from,to,source,correlationId});
    }
    @Get(':id')
    @Header('Cache-Control','no-store')
    findOne(@Param('id',ParseIntPipe) id:number){return this.service.findOne(id);}
}
