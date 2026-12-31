import { ProviderExecution } from '../../contracts';
import { op } from '../operation';

export const linkedin: ProviderExecution = {
    apis: {
        linkedin: { origin: 'https://api.linkedin.com', operations: [op('linkedin.userinfo', 'GET', '/v2/userinfo', 'read', ['openid'])] },
    },
};
