import { CallHandler, ExecutionContext, HttpException, Injectable, InternalServerErrorException, NestInterceptor } from '@nestjs/common';
import { catchError, throwError } from 'rxjs';

/** Never return ORM/transport exception payloads, which may contain encrypted credentials or provider responses. */
@Injectable()
export class ExternalConnectionErrorInterceptor implements NestInterceptor {
    intercept(_context: ExecutionContext, next: CallHandler) {
        return next.handle().pipe(catchError(error => throwError(() =>
            error instanceof HttpException ? error : new InternalServerErrorException('External connection operation failed'))));
    }
}
