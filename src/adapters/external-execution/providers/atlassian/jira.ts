import { API_KEY } from '../../../external-authentication/authentication-types';
import { ExternalAnswer, ExternalApiPolicy } from '../../contracts';
import { op } from '../operation';

const user = ['read:jira-user'];
const work = ['read:jira-work'];

/** API tokens work on the customer's own site. OAuth grants would need api.atlassian.com/ex/jira/<cloudId> instead. */
export const jira: ExternalApiPolicy = {
    origin: { siteField: 'site' },
    authentication: API_KEY,
    operations: [
        op('jira.myself', 'GET', '/rest/api/3/myself', 'read', user),
        // Only projects the token's account can view. Paged with startAt; isLast marks the final page.
        op('jira.projects.list', 'GET', '/rest/api/3/project/search', 'read', work, ['startAt', 'maxResults', 'orderBy', 'query', 'keys', 'expand']),
        op('jira.issues.search', 'GET', '/rest/api/3/search/jql', 'read', work, ['jql', 'nextPageToken', 'maxResults', 'fields', 'expand']),
        op('jira.issues.get', 'GET', '/rest/api/3/issue/:issueIdOrKey', 'read', work, ['fields', 'expand']),
    ],
};

/** With a token it does not accept, Jira still answers many reads as an anonymous visitor: 200 and an empty list. */
export const statusOf = ({ status, headers }: ExternalAnswer) => /\bAUTHENTICATED_FAILED\b/.test(String(headers['x-seraph-loginreason'] ?? '')) ? 401 : status;
