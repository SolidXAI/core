import { BadRequestException } from '@nestjs/common';
import { isUsableProviderCode } from './shared-external-connection';

/** A setting that holds the slug of a shared external connection. Personal connections are chosen per chat, never here. */
export const SHARED_CONNECTION = 'sharedExternalConnection';

type SettingDefinition = { name: string; type?: string; selectionStaticValues?: string[]; readonly?: boolean; defaultValue?: unknown; providerCode?: unknown };

const isUnset = (value: unknown) => value === undefined || value === null || value === '';

/** JSON columns hold JSON text when they were saved through the API, and parsed JSON otherwise. */
export function parseConfiguration(value: unknown): any {
    if (typeof value !== 'string') return value;
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

function settingsByName(schema: unknown): Map<string, SettingDefinition> {
    const settings = parseConfiguration(schema);
    return new Map((Array.isArray(settings) ? settings : []).filter((setting) => setting?.name).map((setting) => [setting.name, setting]));
}

function isStillOffered(setting: SettingDefinition, value: unknown): boolean {
    if (setting.type !== 'selectionStatic') return true;
    const options = (setting.selectionStaticValues ?? []).map((option) => option.split(':')[0]);
    return (Array.isArray(value) ? value : [value]).every((item) => options.includes(String(item)));
}

/** A connection chosen for one provider is of no use to another. */
const isSameProvider = (current: SettingDefinition | undefined, next: SettingDefinition) =>
    next.type !== SHARED_CONNECTION || current?.providerCode === next.providerCode;

/** Whether the new schema sets a read-only value that was not there before. It replaces the one people filled in. */
function isNewlyFixed(current: SettingDefinition | undefined, next: SettingDefinition): boolean {
    if (!next.readonly || isUnset(next.defaultValue)) return false;
    return !current?.readonly || JSON.stringify(current.defaultValue) !== JSON.stringify(next.defaultValue);
}

/**
 * The saved values that still fit after a tool group's schema changed. A value is dropped when its setting was removed,
 * renamed or given another type, when the chosen option is gone, or when the schema now fixes the value.
 */
export function keepFittingValues(currentSchema: unknown, nextSchema: unknown, values: Record<string, unknown>): Record<string, unknown> {
    const current = settingsByName(currentSchema);
    const next = settingsByName(nextSchema);
    return Object.fromEntries(Object.entries(values).filter(([name, value]) => {
        const setting = next.get(name);
        return setting !== undefined && setting.type === current.get(name)?.type && isSameProvider(current.get(name), setting) && isStillOffered(setting, value)
            && !isNewlyFixed(current.get(name), setting);
    }));
}

type SettingRule = SettingDefinition & { required?: boolean; visible?: boolean; visibleWhen?: Record<string, unknown> };

const isEmpty = (value: unknown) => isUnset(value) || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);

export const hasSettings = (schema: unknown) => settingsByName(schema).size > 0;

/** Whether every required setting that applies has a value or a default. True for a group without settings. */
export function hasRequiredValues(schema: unknown, savedValues: unknown): boolean {
    const settings = settingsByName(schema) as Map<string, SettingRule>;
    const values = parseConfiguration(savedValues) ?? {};
    const valueOf = (name: string) => (isUnset(values[name]) ? settings.get(name)?.defaultValue : values[name]);
    const applies = (setting: SettingRule) => setting.visible !== false && Object.entries(setting.visibleWhen ?? {})
        .every(([name, expected]) => (Array.isArray(expected) ? expected.includes(valueOf(name)) : valueOf(name) === expected));
    return [...settings.values()].every((setting) => !setting.required || !applies(setting) || !isEmpty(valueOf(setting.name)));
}

/** Keys of the Secrets the saved values refer to: a `secret` setting holds "$" plus the key. */
export function secretKeysOf(schema: unknown, savedValues: unknown): string[] {
    const values = parseConfiguration(savedValues) ?? {};
    const keys = [...settingsByName(schema).values()].filter((setting) => setting.type === 'secret').map((setting) => values[setting.name])
        .filter((value) => typeof value === 'string' && value.length > 1 && value.startsWith('$')).map((value) => value.slice(1));
    return [...new Set<string>(keys)];
}

/** Refuses connection settings that could never work. */
export function assertConnectionSettings(schema: unknown): void {
    for (const setting of settingsByName(schema).values()) {
        if (setting.type !== SHARED_CONNECTION) continue;
        if (!isUsableProviderCode(setting.providerCode)) throw new BadRequestException(`Setting ${setting.name} needs the providerCode of a provider with operations, such as "google".`);
        if (!isUnset(setting.defaultValue)) throw new BadRequestException(`Setting ${setting.name} is a connection and cannot have a default value.`);
    }
}

/** The shared connections the saved values name, by setting. */
export function sharedConnectionsOf(schema: unknown, savedValues: unknown): { name: string; providerCode: string; slug: unknown }[] {
    const values = parseConfiguration(savedValues) ?? {};
    return [...settingsByName(schema).values()].filter((setting) => setting.type === SHARED_CONNECTION && !isUnset(values[setting.name]))
        .map((setting) => ({ name: setting.name, providerCode: String(setting.providerCode), slug: values[setting.name] }));
}

const TEXT_ONLY_KEYS = ['displayName', 'description', 'placeholder'];

/** What one setting asks for, as text: everything but its labels, always in the same order. */
function requirementsOf(setting: SettingDefinition): string {
    const requirements = Object.entries(setting).filter(([key]) => !TEXT_ONLY_KEYS.includes(key));
    return JSON.stringify(requirements.sort(([a], [b]) => a.localeCompare(b)));
}

/** Whether two schemas ask for the same settings. Order and texts such as labels do not matter. */
export function asksForTheSame(currentSchema: unknown, nextSchema: unknown): boolean {
    const current = [...settingsByName(currentSchema).values()].map(requirementsOf).sort();
    const next = [...settingsByName(nextSchema).values()].map(requirementsOf).sort();
    return JSON.stringify(current) === JSON.stringify(next);
}

/** What else changes on a group when its schema is replaced: values that no longer fit are dropped, and new settings need setup. */
export function afterSchemaChange(
    group: { configurationSchema?: unknown; configurationValues?: unknown } | null | undefined, nextSchema: unknown,
): { configured?: boolean; configurationValues?: string } {
    const values = parseConfiguration(group?.configurationValues);
    return {
        ...(!hasSettings(nextSchema) ? { configured: true } : !asksForTheSame(group?.configurationSchema, nextSchema) ? { configured: false } : {}),
        ...(values && { configurationValues: JSON.stringify(keepFittingValues(group?.configurationSchema, nextSchema, values)) }),
    };
}
