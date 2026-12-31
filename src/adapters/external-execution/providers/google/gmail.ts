import { BadRequestException } from '@nestjs/common';
import { ExternalApiPolicy } from '../../contracts';
import { op } from '../operation';

const scope = 'https://www.googleapis.com/auth/gmail.';
const fullAccess = 'https://mail.google.com/';
const read = [scope + 'readonly', scope + 'modify', scope + 'metadata', fullAccess];
const search = [scope + 'readonly', scope + 'modify', fullAccess];
const draft = [scope + 'compose', scope + 'modify', fullAccess];
const send = [scope + 'send', ...draft];
const modify = [scope + 'modify', fullAccess];
const labels = [scope + 'labels', ...modify];

/** Only a raw message, optionally in a thread: nothing that can select another identity or an arbitrary URL. */
function validateSendBody(body: any) {
    if (Object.keys(body ?? {}).some(k => k !== 'raw' && k !== 'threadId') || typeof body?.raw !== 'string') throw new BadRequestException('Invalid Gmail send body');
}

/** A draft holds one raw message, under the same rules as sending. */
function validateDraftBody(body: any) {
    const message = body?.message;
    if (Object.keys(body ?? {}).some(k => k !== 'message') || !message || typeof message !== 'object' || Array.isArray(message)) throw new BadRequestException('Invalid Gmail draft body');
    validateSendBody(message);
}
/** Sends a saved draft by ID. A new message goes through `gmail.messages.send`. */
function validateDraftSendBody(body: any) {
    if (Object.keys(body ?? {}).some(k => k !== 'id') || typeof body?.id !== 'string' || !body.id) throw new BadRequestException('Invalid Gmail draft send body');
}

export const gmail: ExternalApiPolicy = {
    origin: 'https://gmail.googleapis.com',
    operations: [
        op('gmail.messages.list', 'GET', '/gmail/v1/users/me/messages', 'read', search, ['q', 'maxResults', 'pageToken', 'labelIds', 'includeSpamTrash']),
        op('gmail.messages.get', 'GET', '/gmail/v1/users/me/messages/:id', 'read', read, ['format', 'metadataHeaders']),
        { ...op('gmail.messages.send', 'POST', '/gmail/v1/users/me/messages/send', 'write', send), validateBody: validateSendBody },
        op('gmail.messages.modify', 'POST', '/gmail/v1/users/me/messages/:id/modify', 'write', modify),
        op('gmail.drafts.list', 'GET', '/gmail/v1/users/me/drafts', 'read', draft, ['q', 'maxResults', 'pageToken', 'includeSpamTrash']),
        op('gmail.drafts.get', 'GET', '/gmail/v1/users/me/drafts/:id', 'read', draft, ['format']),
        { ...op('gmail.drafts.create', 'POST', '/gmail/v1/users/me/drafts', 'write', draft), validateBody: validateDraftBody },
        { ...op('gmail.drafts.update', 'PUT', '/gmail/v1/users/me/drafts/:id', 'write', draft), validateBody: validateDraftBody },
        op('gmail.drafts.delete', 'DELETE', '/gmail/v1/users/me/drafts/:id', 'write', draft),
        { ...op('gmail.drafts.send', 'POST', '/gmail/v1/users/me/drafts/send', 'write', draft), validateBody: validateDraftSendBody },
        op('gmail.labels.list', 'GET', '/gmail/v1/users/me/labels', 'read', [...read, ...labels]),
        op('gmail.labels.get', 'GET', '/gmail/v1/users/me/labels/:id', 'read', [...read, ...labels]),
        op('gmail.labels.create', 'POST', '/gmail/v1/users/me/labels', 'write', labels),
        op('gmail.labels.update', 'PATCH', '/gmail/v1/users/me/labels/:id', 'write', labels),
        op('gmail.labels.delete', 'DELETE', '/gmail/v1/users/me/labels/:id', 'write', labels),
    ],
};
