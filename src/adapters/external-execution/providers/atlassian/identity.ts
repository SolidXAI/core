import { OAUTH } from '../../../external-authentication/authentication-types';
import { ExternalApiPolicy } from '../../contracts';
import { op } from '../operation';

/** The User Identity API, which only accepts OAuth grants. */
export const identity: ExternalApiPolicy = {
    origin: 'https://api.atlassian.com',
    authentication: OAUTH,
    operations: [op('atlassian.me', 'GET', '/me', 'read', ['read:me'])],
};
