import { filtered, gql, page, pageInfo } from './graphql';

const read = ['read'];

/** What is needed to find the IDs that issues refer to. */
export const workspace = [
    gql('linear.me', 'read', read, 'query { viewer { id name displayName email organization { id name urlKey } } }'),
    gql('linear.teams.list', 'read', read, `query($first: Int, $after: String) { teams(first: $first, after: $after) { nodes { id key name } ${pageInfo} } }`, page),
    gql('linear.projects.list', 'read', read, `query($first: Int, $after: String, $filter: ProjectFilter) { projects(first: $first, after: $after, filter: $filter) { nodes { id name description url startDate targetDate } ${pageInfo} } }`, filtered),
    // The columns of a team's board, such as Todo or Done.
    gql('linear.states.list', 'read', read, `query($first: Int, $after: String, $filter: WorkflowStateFilter) { workflowStates(first: $first, after: $after, filter: $filter) { nodes { id name type position team { id key } } ${pageInfo} } }`, filtered),
    gql('linear.labels.list', 'read', read, `query($first: Int, $after: String, $filter: IssueLabelFilter) { issueLabels(first: $first, after: $after, filter: $filter) { nodes { id name color team { id key } } ${pageInfo} } }`, filtered),
    gql('linear.users.list', 'read', read, `query($first: Int, $after: String, $filter: UserFilter) { users(first: $first, after: $after, filter: $filter) { nodes { id name displayName email active } ${pageInfo} } }`, filtered),
];
