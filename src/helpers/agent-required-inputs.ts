import { BadRequestException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { AgentToolGroup } from '../entities/agent-tool-group.entity';
import { parseConfiguration, SHARED_CONNECTION } from './agent-tool-group-configuration';
import { isConnectionSlug, isUsableProviderCode, requireSharedConnection } from './shared-external-connection';

/** An input for which the user picks an external connection when a chat starts. */
export const CONNECTION_INPUT = 'externalConnection';

const DATA_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'date', 'datetime', 'object', 'array', CONNECTION_INPUT]);

/** Keep the stored JSON contract consistent with the AgentHub runtime; accept historical aliases. */
export function normalizeAgentRequiredInputs(value: unknown): string {
  try {
    let definitions: any = typeof value === 'string' ? JSON.parse(value) : value;
    if (definitions == null) definitions = [];
    if (!Array.isArray(definitions) && typeof definitions === 'object') {
      definitions = Object.entries(definitions).map(([name, definition]) => ({ name, ...(definition as object) }));
    }
    if (!Array.isArray(definitions)) throw new Error('Required inputs must be an array.');
    const names = new Set<string>(), filled = new Set<string>();
    const normalized = definitions.map((definition: any) => {
      if (!definition || typeof definition !== 'object' || Array.isArray(definition)) throw new Error('Invalid input definition.');
      const name = String(definition.name ?? definition.variableName ?? '').trim();
      const dataType = definition.dataType ?? definition.type ?? 'string';
      if (!name || names.has(name.toLowerCase()) || ['__proto__', 'constructor', 'prototype'].includes(name)) {
        throw new Error('Each input must have a unique, valid name.');
      }
      if (!DATA_TYPES.has(dataType)) throw new Error(`Unsupported input data type: ${dataType}`);
      names.add(name.toLowerCase());
      const defaultValue = definition.defaultValue ?? null;
      if (defaultValue !== null && !validValue(dataType, defaultValue)) {
        throw new Error(`Default value for ${name} must have data type ${dataType}.`);
      }
      const connection = dataType === CONNECTION_INPUT ? connectionProperties(name, definition, filled) : {};
      return { name, description: String(definition.description ?? '').trim(), dataType,
        defaultValue, optional: definition.optional === true, ...connection };
    });
    return JSON.stringify(normalized);
  } catch (error) {
    throw new BadRequestException(error instanceof Error ? error.message : 'Invalid requiredInputs JSON.');
  }
}

/** What a connection input needs on top: which provider, how much access, and which tool group setting it fills. */
function connectionProperties(name: string, definition: any, filled: Set<string>) {
  const { providerCode, access = 'read', fills } = definition;
  if (!isUsableProviderCode(providerCode)) throw new Error(`Input ${name} needs the providerCode of a provider with operations, such as "google".`);
  if (!['read', 'write'].includes(access)) throw new Error(`Input ${name} must have access "read" or "write".`);
  const toolGroup = typeof fills?.toolGroup === 'string' ? fills.toolGroup.trim() : '', setting = typeof fills?.setting === 'string' ? fills.setting.trim() : '';
  if (!toolGroup || !setting) throw new Error(`Input ${name} must name the tool group and setting it fills.`);
  const target = JSON.stringify([toolGroup, setting]);
  if (filled.has(target)) throw new Error(`Only one input can fill ${toolGroup}.${setting}.`);
  filled.add(target);
  return { providerCode, access, fills: { toolGroup, setting } };
}

/** Checks connection inputs against what exists: the setting each one fills, and its default connection. */
export async function assertConnectionInputs(m: EntityManager, normalizedInputs: string): Promise<void> {
  for (const input of JSON.parse(normalizedInputs)) {
    if (input.dataType !== CONNECTION_INPUT) continue;
    const { toolGroup, setting } = input.fills;
    const group = await m.getRepository(AgentToolGroup).findOne({ where: { name: toolGroup } });
    const schema = parseConfiguration(group?.configurationSchema);
    const target = (Array.isArray(schema) ? schema : []).find((field: any) => field?.name === setting);
    if (target?.type !== SHARED_CONNECTION || target.providerCode !== input.providerCode) {
      throw new BadRequestException(`Input ${input.name} fills ${toolGroup}.${setting}, which is not a ${input.providerCode} connection setting.`);
    }
    if (input.defaultValue !== null) await requireSharedConnection(m, input.defaultValue, input.providerCode, `The default of input ${input.name}`);
  }
}

function validValue(dataType: string, value: unknown): boolean {
  if (dataType === 'boolean') return typeof value === 'boolean';
  if (dataType === 'integer') return typeof value === 'number' && Number.isSafeInteger(value);
  if (dataType === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (dataType === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value);
  if (dataType === 'array') return Array.isArray(value);
  if (dataType === CONNECTION_INPUT) return isConnectionSlug(value);
  if (typeof value !== 'string') return false;
  if (dataType === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (dataType === 'datetime') return /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value));
  return dataType === 'string';
}
