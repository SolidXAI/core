import { ProviderExecution } from '../../contracts';
import { op } from '../operation';

export const x: ProviderExecution = {
    apis: {
        x: { origin: 'https://api.x.com', operations: [op('x.me', 'GET', '/2/users/me', 'read', ['users.read'], ['user.fields'])] },
    },
};
