import { SetMetadata } from '@nestjs/common';

export const SKIP_PERMISSIONS_KEY = 'skipPermissions';
/** Skip route permissions after AuthenticationGuard has authenticated the caller. */
export const SkipPermissions = () => SetMetadata(SKIP_PERMISSIONS_KEY, true);
