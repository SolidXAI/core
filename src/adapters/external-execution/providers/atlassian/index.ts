import { ProviderExecution } from '../../contracts';
import { op } from '../operation';

export const atlassian: ProviderExecution = {
    apis: {
        atlassian: { origin: 'https://api.atlassian.com', operations: [op('atlassian.me', 'GET', '/me', 'read', ['read:me'])] },
    },
};
