import { ProviderExecution } from '../../contracts';
import { isApplicationError, statusOf } from './graphql';
import { issues } from './issues';
import { workspace } from './workspace';

export const linear: ProviderExecution = {
    apis: { linear: { origin: 'https://api.linear.app', operations: [...workspace, ...issues] } },
    isApplicationError, statusOf,
};
