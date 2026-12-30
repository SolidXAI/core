import { op } from '../operation';
import { read } from './cards';

const page = ['fields', 'limit', 'before', 'since'];

export const boards = [
    // Every board the account belongs to. `filter` is all, open, closed, starred and so on.
    op('trello.boards.list', 'GET', '/1/members/me/boards', 'read', read, ['filter', 'fields', 'lists']),
    op('trello.boards.get', 'GET', '/1/boards/:id', 'read', read, ['fields', 'lists', 'labels', 'members']),
    op('trello.boards.lists', 'GET', '/1/boards/:id/lists', 'read', read, ['filter', 'fields', 'cards', 'card_fields']),
    op('trello.boards.cards', 'GET', '/1/boards/:id/cards', 'read', read, page),
    op('trello.lists.cards', 'GET', '/1/lists/:id/cards', 'read', read, page),
];
