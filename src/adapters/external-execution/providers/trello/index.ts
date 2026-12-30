import { ExternalApiPolicy, ProviderExecution } from '../../contracts';
import { op } from '../operation';
import { boards } from './boards';
import { cards, read } from './cards';

const trelloApi: ExternalApiPolicy = {
    origin: 'https://api.trello.com',
    operations: [
        op('trello.me', 'GET', '/1/members/me', 'read', ['read:member:trello'], ['fields']),
        op('trello.search', 'GET', '/1/search', 'read', read, ['query', 'modelTypes', 'idBoards', 'board_fields', 'boards_limit', 'card_fields', 'cards_limit', 'cards_page', 'partial']),
        ...boards,
        ...cards,
    ],
};

export const trello: ProviderExecution = {
    apis: { trello: trelloApi },
    // Trello also answers 401 when a working token may not do something. Only "invalid token" and the like mean it is dead.
    statusOf: ({ status, body }) => status === 401 && /\bunauthorized\b/i.test(body ?? '') ? 403 : status,
};
