import { ProviderExecution } from '../../contracts';
import { identity } from './identity';
import { jira, statusOf } from './jira';

// The keys are recorded in the activity log, so `atlassian` keeps its name.
export const atlassian: ProviderExecution = { apis: { atlassian: identity, jira }, statusOf };
