import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Request } from 'express';

import { INTERNAL_RUN_KEY_HEADER, internalRunKeyValid } from '../testing/internal-run-key';

/**
 * Guards the server-to-server test-run routes (`POST /test-runs`, `/test-runs/cancel`). They carry no
 * user login, so they were `@Public()`; that let anyone trigger a run whose scenario can read stored
 * secrets and call any URL. This requires the shared internal key instead, so only a trusted in-cluster
 * caller (TestHub) can start or cancel runs.
 *
 * Applied alongside `@Public()`: the global auth guard skips user-token checks for a public route, and
 * this guard then enforces the internal key — the route ends up MORE restricted, never less.
 */
@Injectable()
export class InternalRunKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const presented = request.headers[INTERNAL_RUN_KEY_HEADER];
    const value = Array.isArray(presented) ? presented[0] : presented;
    if (!internalRunKeyValid(value)) {
      throw new UnauthorizedException('Missing or invalid internal run key');
    }
    return true;
  }
}
