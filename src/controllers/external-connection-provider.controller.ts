import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { UseGuards, UseInterceptors } from '@nestjs/common';
import { NoFilesInterceptor } from '@nestjs/platform-express';
import { externalFormInput } from './external-connection-form-input';
import { ExternalConnectionErrorInterceptor } from '../interceptors/external-connection-error.interceptor';
import { ApiBearerAuth, ApiBody, ApiTags } from '@nestjs/swagger';
import { SolidRequestContextDecorator } from '../decorators/solid-request-context.decorator';
import { SolidRequestContextDto } from '../dtos/solid-request-context.dto';
import { CreateExternalConnectionProviderDto, UpdateExternalConnectionProviderDto } from '../dtos/external-connection.dto';
import { ExternalConnectionService } from '../services/external-connection.service';
import { ExternalConnectionAccessGuard } from '../guards/external-connection-access.guard';

@UseInterceptors(ExternalConnectionErrorInterceptor)
@ApiTags('External Connections')
@ApiBearerAuth('jwt')
@UseGuards(ExternalConnectionAccessGuard)
@Controller('external-connection-provider')
export class ExternalConnectionProviderController {
    constructor(private readonly service: ExternalConnectionService) {}
    @Post()
    @UseInterceptors(NoFilesInterceptor({ limits: { fields: 32, fieldSize: 32768 } }))
    @ApiBody({ type: CreateExternalConnectionProviderDto })
    create(@Req() req: Request, @Body() body: unknown, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.createProvider(req.is('multipart/form-data') ? externalFormInput(body, 'provider', false) : body, ctx.activeUser);
    }
    @Get()
    findMany(@Query('limit') limit: string, @Query('offset') offset: string, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.listProviders(ctx.activeUser, limit, offset);
    }
    @Get('options')
    options(@Query('limit') limit: string, @Query('offset') offset: string, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.providerOptions(ctx.activeUser, limit, offset);
    }
    @Get('definitions')
    definitions(@SolidRequestContextDecorator() ctx: SolidRequestContextDto) { return this.service.providerDefinitions(ctx.activeUser); }
    @Get('callback-url')
    callbackUrl(@Query('code') code: string, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.callbackUrl(code, ctx.activeUser);
    }
    @Get(':id')
    findOne(@Param('id', ParseIntPipe) id: number, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.getProvider(id, ctx.activeUser);
    }
    @Put(':id')
    @UseInterceptors(NoFilesInterceptor({ limits: { fields: 32, fieldSize: 32768 } }))
    update(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @Body() body: unknown, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.updateProvider(id, req.is('multipart/form-data') ? externalFormInput(body, 'provider', true) : body, ctx.activeUser);
    }
    @Patch(':id')
    @ApiBody({ type: UpdateExternalConnectionProviderDto })
    partialUpdate(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.updateProvider(id, body, ctx.activeUser);
    }
}
