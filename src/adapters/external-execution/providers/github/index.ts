import { ProviderExecution } from '../../contracts';
import { op } from '../operation';

export const github: ProviderExecution = {
    apis: {
        github: { origin: 'https://api.github.com', operations: [op('github.user', 'GET', '/user', 'read', ['read:user', 'user'])] },
    },
    // GitHub rejects requests without a User-Agent.
    headers: { 'User-Agent': 'SolidX' },
};
