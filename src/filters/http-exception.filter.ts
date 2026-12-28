// src/common/filters/http-exception.filter.ts
import {
    ExceptionFilter,
    Catch,
    ArgumentsHost,
    Logger,
    Injectable,
    HttpException,
} from '@nestjs/common';
import { Response, Request } from 'express';
import { HttpStatusCodeMessages, safeExternalConnectionUrl } from '../interceptors/logging.interceptor';
import { ErrorMapperService } from 'src/helpers/error-mapper.service';
import { ErrorCode } from 'src/interfaces';


@Catch()
@Injectable()
export class HttpExceptionFilter implements ExceptionFilter {
    private readonly logger = new Logger(HttpExceptionFilter.name);

    constructor(private readonly errorMapper: ErrorMapperService) {
        this.logger.debug('HttpExceptionFilter initialized');
    }

    catch(exception: any, host: ArgumentsHost) {
        const ctx = host.switchToHttp();
        const response = ctx.getResponse<Response>();
        const request = ctx.getRequest<Request>();

        const isHttp = exception instanceof HttpException;
        const explicitStatus = isHttp ? exception.getStatus() : undefined;

        // Errors from http-errors-style libraries (e.g. body-parser's PayloadTooLargeError)
        // are plain Errors carrying their own status. Honour it rather than collapsing to 500.
        const rawStatus = exception?.status ?? exception?.statusCode;
        const derivedStatus =
            typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 600
                ? rawStatus
                : undefined;

        // Canonical code + static message
        const code: ErrorCode = this.errorMapper.mapException(exception);
        const defaultStatus = this.errorMapper.getHttpStatus(code);
        const message = code === 'solidx-unknown-error' ? `${exception?.message}` : this.errorMapper.getMessage(code);

        // derivedStatus must precede defaultStatus: getHttpStatus() returns a hard 500
        // for unmatched codes, so it is never undefined and would always win otherwise.
        const status = explicitStatus ?? derivedStatus ?? defaultStatus ?? 500;

        // Logging
        this.logger.error(
            `[${status} ${HttpStatusCodeMessages[status] || 'Internal Server Error'}] ${request?.method} ${safeExternalConnectionUrl(request?.url)} - ${exception?.message || message} [code=${code}]`,
        );
        if (exception?.stack) {
            this.logger.error(exception.stack);
        }

        // Preserve any extra data the exception carried (optional)
        const extra =
            (isHttp && (exception.getResponse?.() as any)) ??
            exception?.response ??
            {};

        // Keep your legacy shape; add canonical code
        response.status(status).json({
            statusCode: status,
            statusCodeMessage: HttpStatusCodeMessages[status] || 'Internal Server Error',
            // Keeping this for backward compatibility..
            message: message,
            errorCode: code,
            error: message,
            // We can make this conditional based on whether we are running in prod mode or dev mode...
            // errorStack: exception.stack,
            data: extra,
        });
    }
}