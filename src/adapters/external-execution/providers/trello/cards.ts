import { BadRequestException } from '@nestjs/common';
import { op } from '../operation';

export const read = ['read:board:trello'];
const write = ['write:board:trello'];

const text = (v: unknown) => typeof v === 'string' && v.length <= 16384;
const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9]{1,64}$/.test(v);
const ids = (v: unknown) => Array.isArray(v) && v.length <= 100 && v.every(id);
const date = (v: unknown) => v === null || typeof v === 'string' && Number.isFinite(Date.parse(v));
const flag = (v: unknown) => typeof v === 'boolean';
const card: Record<string, (v: unknown) => boolean> = {
    name: text, desc: text, idList: id, idMembers: ids, idLabels: ids, due: date, start: date, dueComplete: flag,
    pos: v => v === 'top' || v === 'bottom' || typeof v === 'number' && Number.isFinite(v) && v > 0,
};
/** Only listed fields: Trello also reads `key` and `token` from the body, and can fetch a URL given in `urlSource`. */
const checked = (allowed: typeof card, required: string[] = []) => (body: any) => {
    const names = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
    if (!names.length || names.some(n => !Object.prototype.hasOwnProperty.call(allowed, n) || !allowed[n](body[n])) || required.some(n => !names.includes(n)))
        throw new BadRequestException('Invalid Trello request body');
};

export const cards = [
    op('trello.cards.get', 'GET', '/1/cards/:id', 'read', read, ['fields', 'members', 'member_fields', 'checklists', 'attachments', 'list', 'board', 'actions']),
    { ...op('trello.cards.create', 'POST', '/1/cards', 'write', write), validateBody: checked(card, ['idList', 'name']) },
    // Moving a card is an update of idList, and of idBoard for another board. `closed` archives it.
    { ...op('trello.cards.update', 'PUT', '/1/cards/:id', 'write', write), validateBody: checked({ ...card, idBoard: id, closed: flag }) },
    { ...op('trello.cards.comment', 'POST', '/1/cards/:id/actions/comments', 'write', write), validateBody: checked({ text: v => text(v) && !!(v as string).trim() }, ['text']) },
];
