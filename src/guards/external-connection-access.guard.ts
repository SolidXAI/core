import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Reflector } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { ClsService } from 'nestjs-cls';
import { REQUEST_USER_KEY } from '../constants';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { currentExternalActor } from '../helpers/external-connection-permissions';

/** Additional controller-local check: revalidate current permissions after the global guards. */
@Injectable()
export class ExternalConnectionAccessGuard implements CanActivate {
    constructor(@InjectDataSource('default') private readonly db: DataSource, private readonly reflector: Reflector, private readonly cls: ClsService) { }
    async canActivate(context: ExecutionContext) {
        if (this.reflector.get(IS_PUBLIC_KEY, context.getHandler())) {
            return true;
        }
        const req = context.switchToHttp().getRequest(), original = req[REQUEST_USER_KEY];
        if (!original) {
            throw new UnauthorizedException();
        }
        const actor = await currentExternalActor(this.db.manager, original.sub);
        if (!actor.permissions.includes(context.getClass().name + '.' + context.getHandler().name)) {
            return false;
        }
        const fresh = { ...original, ...actor };
        req[REQUEST_USER_KEY] = fresh;
        this.cls.set(REQUEST_USER_KEY, fresh);
        return true;
    }
}
