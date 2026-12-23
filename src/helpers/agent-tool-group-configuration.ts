type SettingDefinition = { name: string; type?: string; selectionStaticValues?: string[] };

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

/**
 * The saved values that still fit after a tool group's schema changed. A value is dropped when its setting was removed,
 * renamed or given another type, or when the chosen option is gone.
 */
export function keepFittingValues(currentSchema: unknown, nextSchema: unknown, values: Record<string, unknown>): Record<string, unknown> {
    const current = settingsByName(currentSchema);
    const next = settingsByName(nextSchema);
    return Object.fromEntries(Object.entries(values).filter(([name, value]) => {
        const setting = next.get(name);
        return setting !== undefined && setting.type === current.get(name)?.type && isStillOffered(setting, value);
    }));
}

type SettingRule = SettingDefinition & { required?: boolean; defaultValue?: unknown; visible?: boolean; visibleWhen?: Record<string, unknown> };

const isUnset = (value: unknown) => value === undefined || value === null || value === '';
const isEmpty = (value: unknown) => isUnset(value) || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);

/**
 * Whether a group has settings and every required one that applies has a value or a default. Worked out from the schema and
 * the saved values, never stored. The Agent Hub UI shows the same answer as a chip: `groupSetup` in core-ui's toolsHubData.ts.
 */
export function isConfigured(schema: unknown, savedValues: unknown): boolean {
    const settings = settingsByName(schema) as Map<string, SettingRule>;
    const values = parseConfiguration(savedValues) ?? {};
    const valueOf = (name: string) => (isUnset(values[name]) ? settings.get(name)?.defaultValue : values[name]);
    const applies = (setting: SettingRule) => setting.visible !== false && Object.entries(setting.visibleWhen ?? {})
        .every(([name, expected]) => (Array.isArray(expected) ? expected.includes(valueOf(name)) : valueOf(name) === expected));
    return settings.size > 0 && [...settings.values()].every((setting) => !setting.required || !applies(setting) || !isEmpty(valueOf(setting.name)));
}
