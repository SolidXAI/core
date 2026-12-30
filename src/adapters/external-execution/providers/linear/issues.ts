import { date, filled, filtered, gql, id, ids, orNull, page, pageInfo, text, whole } from './graphql';

const read = ['read'];
const summary = 'id identifier title url priority dueDate createdAt updatedAt state { id name type } team { id key } assignee { id name } project { id name }';
const order = { orderBy: (v: unknown) => v === 'createdAt' || v === 'updatedAt' };
const reference = orNull(id);
/** Null clears a value. Priority is 0 none, 1 urgent, 2 high, 3 normal, 4 low. */
const issue = {
    title: filled, description: text, stateId: id, assigneeId: reference, projectId: reference, parentId: reference, labelIds: ids,
    priority: whole(0, 4), estimate: orNull(whole(0, 1000)), dueDate: orNull(date),
};

export const issues = [
    gql('linear.issues.list', 'read', read, `query($first: Int, $after: String, $filter: IssueFilter, $orderBy: PaginationOrderBy) { issues(first: $first, after: $after, filter: $filter, orderBy: $orderBy) { nodes { ${summary} } ${pageInfo} } }`, { ...filtered, ...order }),
    gql('linear.issues.search', 'read', read, `query($term: String!, $teamId: String, $first: Int, $after: String) { searchIssues(term: $term, teamId: $teamId, first: $first, after: $after) { nodes { ${summary} } ${pageInfo} } }`, { ...page, term: filled, teamId: id }, ['term']),
    // Wherever an issue ID is expected, an identifier such as ENG-123 works too.
    gql('linear.issues.get', 'read', read, `query($id: String!) { issue(id: $id) { ${summary} description labels { nodes { id name } } comments(first: 50) { nodes { id body createdAt user { id name } } ${pageInfo} } } }`, { id }, ['id']),
    gql('linear.issues.create', 'write', ['write', 'issues:create'], `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${summary} } } }`, { ...issue, teamId: id }, ['teamId', 'title'], input => ({ input })),
    // Moving an issue to another column is an update of stateId.
    gql('linear.issues.update', 'write', ['write'], `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${summary} } } }`, { ...issue, id }, ['id'], ({ id, ...input }) => ({ id, input })),
    gql('linear.comments.create', 'write', ['write', 'comments:create'], 'mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id url body createdAt } } }', { issueId: id, body: filled, parentId: id }, ['issueId', 'body'], input => ({ input })),
];
