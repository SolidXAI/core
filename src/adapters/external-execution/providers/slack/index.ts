import { ProviderExecution } from '../../contracts';
import { op } from '../operation';

export const slack: ProviderExecution = {
    apis: {
        slack: { origin: 'https://slack.com', operations: [op('slack.auth.test', 'POST', '/api/auth.test', 'read', [])] },
    },
    // Slack answers 200 with `ok: false` when a call fails.
    isApplicationError: data => !!data && typeof data === 'object' && !Array.isArray(data) && (data as { ok?: unknown }).ok !== true,
};
