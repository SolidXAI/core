/**
 * Whether an update of a tool or skill changes nothing but its display name. That is only a label, which agents never
 * see, so built-in records can have their own and live agents stay live.
 */
export function changesOnlyDisplayName(dto: object | undefined, isPartialUpdate: boolean, files: unknown[] = []): boolean {
    const sent = Object.entries(dto ?? {}).filter(([key, value]) => key !== 'id' && value !== undefined);
    return isPartialUpdate && !files?.length && sent.length === 1 && sent[0][0] === 'displayName';
}
