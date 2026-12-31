import { ProviderExecution } from '../../contracts';
import { op } from '../operation';

export const microsoft: ProviderExecution = {
    apis: {
        graph: { origin: 'https://graph.microsoft.com', operations: [op('graph.me', 'GET', '/v1.0/me', 'read', ['User.Read'], ['$select'])] },
    },
};
