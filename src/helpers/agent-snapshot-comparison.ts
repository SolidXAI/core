import { NotFoundException } from '@nestjs/common';

/**
 * Compare two published snapshots (see agent-config-snapshot.ts). Returns the same contract as the
 * audit-log reconstruction in AgentConfigVersionRecordService, so the compare page needs no changes,
 * and works for any age of version because nothing is read from Chatter.
 */
type Snapshot = Record<string, any>;
type Side = { label: string; summary: string } | null;

const scalar = (value: unknown): string | null =>
    value === null || value === undefined || value === '' ? null : typeof value === 'object' ? JSON.stringify(value) : String(value);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const GENERAL_FIELDS: Array<[string, string, (s: Snapshot) => unknown, string]> = [
    ['stepLimit', 'Step limit', (s) => s.limits?.stepLimit, 'Not set'],
    ['turnStepLimit', 'Turn step limit', (s) => s.limits?.turnStepLimit, 'Not set'],
    ['costLimit', 'Cost limit', (s) => s.limits?.costLimit, 'Not set'],
    ['temperatureReasoningModel', 'Main model temperature', (s) => s.models?.main?.temperature, 'Provider default'],
    ['topPReasoningModel', 'Main model top P', (s) => s.models?.main?.topP, 'Provider default'],
    ['reasoningEffortReasoningModel', 'Main model reasoning effort', (s) => s.models?.main?.reasoningEffort, 'Provider default'],
    ['temperatureFastModel', 'Fast model temperature', (s) => s.models?.fast?.temperature, 'Provider default'],
    ['topPFastModel', 'Fast model top P', (s) => s.models?.fast?.topP, 'Provider default'],
    ['reasoningEffortFastModel', 'Fast model reasoning effort', (s) => s.models?.fast?.reasoningEffort, 'Provider default'],
    ['name', 'Name', (s) => s.agent?.name, 'Not set'],
    ['title', 'Title', (s) => s.agent?.title, 'Not set'],
    ['description', 'Description', (s) => s.agent?.description, 'Not set'],
    ['iconName', 'Icon', (s) => s.agent?.iconName, 'Not set'],
    ['webhookUrl', 'Webhook URL', (s) => s.agent?.webhookUrl, 'Not set'],
    ['requiredInputs', 'Required inputs', (s) => (s.agent?.requiredInputs?.length ? s.agent.requiredInputs : null), 'Not set'],
    ['secrets', 'Secrets (environment variables)', (s) => (s.secrets ?? []).map((x: any) => x.envVarName ?? `Secret ${x.secretId}`).join(', '), 'None'],
    ['roles', 'Roles at publish time', (s) => (s.roles ?? []).map((x: any) => x.name ?? `Role ${x.roleId}`).join(', '), 'None'],
];

function rowsByRegistryId<T extends { registryId: number; name: string }>(
    left: T[], right: T[], prefix: 'tool' | 'skill', changed: (a: T, b: T) => boolean, summary: (item: T) => string,
) {
    const l = new Map(left.map((item) => [item.registryId, item]));
    const r = new Map(right.map((item) => [item.registryId, item]));
    const ids = [...new Set([...l.keys(), ...r.keys()])].sort((a, b) => a - b);
    return ids.map((id) => {
        const a = l.get(id), b = r.get(id);
        const status = !a ? 'added' : !b ? 'removed' : changed(a, b) ? 'changed' : 'matched';
        const side = (item?: T): Side => (item ? { label: item.name || `${prefix} ${id}`, summary: summary(item) } : null);
        return { id: String(id), status, diffKey: status === 'matched' ? null : `${prefix}:${id}`, left: side(a), right: side(b) };
    });
}

export function compareAgentSnapshots(left: Snapshot, right: Snapshot) {
    const promptChanged = (left.agent?.systemPrompt ?? '') !== (right.agent?.systemPrompt ?? '');
    const skillRows = rowsByRegistryId<any>(left.skills ?? [], right.skills ?? [], 'skill',
        (a, b) => !same(a, b), (item) => (item.alwaysInclude ? 'Always included' : 'Loaded on demand'));
    const toolRows = rowsByRegistryId<any>(left.tools ?? [], right.tools ?? [], 'tool',
        (a, b) => !same(a, b), (item) => (item.requiresApproval ? 'Requires approval' : 'No approval required'));

    const generalFields = GENERAL_FIELDS.map(([key, label, read, emptyLabel]) => {
        const values = [scalar(read(left)), scalar(read(right))];
        return { key, label, status: values[0] !== values[1] ? 'changed' : 'matched', left: values[0], right: values[1], emptyLabel };
    });

    const groups = ([['reasoning', 'Main model configuration', 'main'], ['fast', 'Fast model configuration', 'fast']] as const).map(([id, title, slot]) => {
        const values = [left, right].map((snapshot) => {
            const key = String(snapshot.models?.[slot]?.key ?? '');
            const separator = key.indexOf(':');
            return separator < 0 ? ['', key] : [key.slice(0, separator), key.slice(separator + 1)];
        });
        const fields = ['Provider', 'Model'].map((label, index) => ({
            key: label.toLowerCase(), label,
            status: values[0][index] !== values[1][index] ? 'changed' : 'matched',
            left: values[0][index] || null, right: values[1][index] || null,
        }));
        return { id, title, status: fields.some((field) => field.status === 'changed') ? 'changed' : 'matched', fields };
    });

    return {
        systemPrompt: {
            title: 'System prompt', status: promptChanged ? 'changed' : 'matched', diffKey: promptChanged ? 'systemPrompt' : null,
            left: { label: 'System prompt', summary: promptChanged ? 'Previous instructions' : 'No changes' },
            right: { label: 'System prompt', summary: promptChanged ? 'Updated instructions' : 'No changes' },
        },
        skills: { title: 'Skills', status: skillRows.some((row) => row.status !== 'matched') ? 'changed' : 'matched', rows: skillRows },
        tools: { title: 'Tools', status: toolRows.some((row) => row.status !== 'matched') ? 'changed' : 'matched', rows: toolRows },
        generalConfiguration: {
            title: 'General configuration',
            status: generalFields.some((field) => field.status === 'changed') ? 'changed' : 'matched',
            fields: generalFields,
        },
        modelConfiguration: {
            title: 'Model configuration', status: groups.some((group) => group.status === 'changed') ? 'changed' : 'matched', groups,
        },
    };
}

const text = (value: unknown) => (value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value));

/** The detail behind one diffKey of compareAgentSnapshots. */
export function diffAgentSnapshots(left: Snapshot, right: Snapshot, diffKey: string) {
    if (diffKey === 'systemPrompt') {
        return { diffKey, title: 'System prompt', language: 'markdown',
            oldValue: left.agent?.systemPrompt ?? '', newValue: right.agent?.systemPrompt ?? '' };
    }
    const [kind, rawId] = diffKey.split(':');
    const id = Number(rawId);
    const list = kind === 'tool' ? 'tools' : 'skills';
    const a = (left[list] ?? []).find((item: any) => item.registryId === id);
    const b = (right[list] ?? []).find((item: any) => item.registryId === id);
    if (!a && !b) throw new NotFoundException(`This ${kind} is not part of either version.`);
    const title = b?.name || a?.name || `${kind} ${id}`;
    if (kind === 'tool') {
        const fields: Array<[string, string]> = [['requiresApproval', 'Requires approval'], ['name', 'Name'], ['type', 'Type'],
            ['sourceCode', 'Source code'], ['checksum', 'Checksum']];
        const rows = fields.map(([field, label]) => ({ id: field, title: label,
            oldValue: a ? text(a[field]) : '', newValue: b ? text(b[field]) : '' }))
            .filter((row) => row.id === 'requiresApproval' || row.oldValue !== row.newValue);
        return { diffKey, title, language: 'text', oldValue: '', newValue: '', rows };
    }
    const rows = [
        { id: 'alwaysInclude', title: 'Always include', oldValue: a ? String(Boolean(a.alwaysInclude)) : '', newValue: b ? String(Boolean(b.alwaysInclude)) : '' },
        { id: 'description', title: 'Description', oldValue: text(a?.description), newValue: text(b?.description) },
        { id: 'tags', title: 'Tags', oldValue: (a?.tags ?? []).join(', '), newValue: (b?.tags ?? []).join(', ') },
        { id: 'body', title: 'Skill body', oldValue: text(a?.body), newValue: text(b?.body) },
    ].filter((row) => row.id === 'alwaysInclude' || row.id === 'body' || row.oldValue !== row.newValue);
    return { diffKey, title, language: 'markdown', oldValue: text(a?.body), newValue: text(b?.body), rows };
}
