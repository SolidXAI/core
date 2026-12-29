import { ProviderExecution } from '../../contracts';
import { drive } from './drive';
import { forbiddenCode } from './errors';
import { gmail } from './gmail';

export const google: ProviderExecution = { apis: { gmail, drive }, forbiddenCode };
