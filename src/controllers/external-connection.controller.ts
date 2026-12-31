import { Body, Controller, Get, Header, HttpCode, Param, ParseIntPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { UseGuards, UseInterceptors } from '@nestjs/common';
import { NoFilesInterceptor } from '@nestjs/platform-express';
import { externalFormInput, externalUiReturnUrl } from './external-connection-form-input';
import { ExternalConnectionErrorInterceptor } from '../interceptors/external-connection-error.interceptor';
import { ApiBearerAuth, ApiBody, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { Public } from '../decorators/public.decorator';
import { SolidRequestContextDecorator } from '../decorators/solid-request-context.decorator';
import { SolidRequestContextDto } from '../dtos/solid-request-context.dto';
import { CreateExternalConnectionDto, SetExternalCredentialDto, UpdateExternalConnectionDto } from '../dtos/external-connection.dto';
import { ExternalConnectionService, externalStateCookie } from '../services/external-connection.service';
import { ExternalConnectionAccessGuard } from '../guards/external-connection-access.guard';

@UseInterceptors(ExternalConnectionErrorInterceptor)
@ApiTags('External Connections')
@ApiBearerAuth('jwt')
@UseGuards(ExternalConnectionAccessGuard)
@Controller('external-connection')
export class ExternalConnectionController {
    constructor(private readonly service: ExternalConnectionService) {}

    @Post()
    @UseInterceptors(NoFilesInterceptor({ limits: { fields: 32, fieldSize: 32768 } }))
    @ApiBody({ type: CreateExternalConnectionDto })
    create(@Req() req: Request, @Body() body: unknown, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.createConnection(req.is('multipart/form-data') ? externalFormInput(body, 'connection', false) : body, ctx.activeUser);
    }
    @Get()
    findMany(@Query('limit') limit: string, @Query('offset') offset: string, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.listConnections(ctx.activeUser, limit, offset);
    }
    @Get('oauth/callback/:providerCode')
    @Public()
    async callback(@Param('providerCode') provider: string, @Query('state') state: string, @Query('code') code: string,
        @Query('error') error: string, @Req() req: Request, @Res() res: Response) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(state)) return res.status(400).json({ status: 'error' });
        const name = externalStateCookie(state);
        const browser = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(name + '='))?.slice(name.length + 1);
        // Callback path matches the original cookie even behind a reverse proxy.
        res.clearCookie(name, { path: req.originalUrl.split('?')[0], httpOnly: true, sameSite: 'lax', secure: req.secure });
        try {
            const result = await this.service.callback(provider, state, browser, code, error);
            const returnUrl = externalUiReturnUrl(result.connectionId);
            if (returnUrl) return res.redirect(303, returnUrl);
            return res.status(result.status === 'connected' ? 200 : 400).json(result);
        } catch {
            return res.status(400).json({ status: 'error', message: 'Invalid or unsuccessful external authorisation' });
        }
    }
    @Get(':id')
    findOne(@Param('id', ParseIntPipe) id: number, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.status(id, ctx.activeUser);
    }
    @Put(':id')
    @UseInterceptors(NoFilesInterceptor({ limits: { fields: 32, fieldSize: 32768 } }))
    update(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @Body() body: unknown, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.updateConnection(id, req.is('multipart/form-data') ? externalFormInput(body, 'connection', true) : body, ctx.activeUser);
    }
    @Patch(':id')
    @ApiBody({ type: UpdateExternalConnectionDto })
    partialUpdate(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.updateConnection(id, body, ctx.activeUser);
    }
    @Post(':id/authorize')
    @Header('Cache-Control', 'no-store')
    async authorize(@Param('id', ParseIntPipe) id: number, @SolidRequestContextDecorator() ctx: SolidRequestContextDto,
        @Res({ passthrough: true }) res: Response) {
        const result = await this.service.authorize(id, ctx.activeUser);
        const callback = new URL(result.redirectUri);
        res.cookie(result.cookieName, result.browser, { httpOnly: true, secure: callback.protocol === 'https:', sameSite: 'lax',
            path: callback.pathname, maxAge: result.expiresIn });
        return { authorizationUrl: result.authorizationUrl };
    }
    /** Save or replace the key of an API key connection. JSON only; the key is never returned. */
    @Post(':id/credential')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    @ApiBody({ type: SetExternalCredentialDto })
    setCredential(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.setCredential(id, body, ctx.activeUser);
    }
    @Get(':id/status')
    status(@Param('id', ParseIntPipe) id: number, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.status(id, ctx.activeUser);
    }
    @Post(':id/refresh')
    refresh(@Param('id', ParseIntPipe) id: number, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.refresh(id, ctx.activeUser);
    }
    @Post(':id/test')
    test(@Param('id', ParseIntPipe) id: number, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.test(id, ctx.activeUser);
    }
    @Post(':id/revoke')
    revoke(@Param('id', ParseIntPipe) id: number, @SolidRequestContextDecorator() ctx: SolidRequestContextDto) {
        return this.service.revoke(id, ctx.activeUser);
    }
}
