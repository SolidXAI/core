import { ProviderExecution } from '../../contracts';
import { op } from '../operation';

export const facebook: ProviderExecution = {
    apis: {
        graph: { origin: 'https://graph.facebook.com', operations: [op('facebook.me', 'GET', '/v24.0/me', 'read', ['public_profile'], ['fields'])] },
    },
};
