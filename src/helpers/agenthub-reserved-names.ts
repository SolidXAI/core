import { BadRequestException } from '@nestjs/common';

export type AgentHubCatalogKind = 'agentToolRegistry' | 'agentSkillRegistry';

/** Normalize registry names so reservation checks are case- and whitespace-insensitive. */
export function normalizeAgentHubName(name: unknown): string {
  return String(name ?? '').trim().toLowerCase();
}

/** Built-in system agent names owned by packaged AgentHub catalogs. */
export const RESERVED_SYSTEM_AGENT_NAMES: ReadonlySet<string> = new Set([
  'solidx-native',
  'testhub',
]);

/** Optional TestHub built-in tool names that must stay free prior to test-hub import. */
export const RESERVED_TEST_HUB_TOOL_NAMES: ReadonlySet<string> = new Set([
  'discover_mobile_elements',
  'test_hub_coverage_items',
  'test_hub_coverage_report',
  'test_hub_media_add',
  'test_hub_media_list',
  'test_hub_mobile_screen_analyze',
  'test_hub_mobile_session',
  'test_hub_repo_map',
  'test_hub_repo_outline',
  'test_hub_repo_read',
  'test_hub_repo_search',
  'test_hub_repo_tree',
  'test_hub_scenario_candidate_get',
  'test_hub_scenario_candidates_author',
  'test_hub_scenario_candidates_decide',
  'test_hub_scenario_candidates_list',
  'test_hub_scenario_candidates_propose',
  'test_hub_scenario_validate',
  'test_hub_scenarios_delete',
  'test_hub_scenarios_list',
  'test_hub_scenarios_save',
  'test_hub_security_check_fix',
  'test_hub_security_fix_context',
  'test_hub_security_report',
  'test_hub_security_scan',
  'test_hub_ui_analyze',
  'test_hub_ui_session',
]);

/** Optional TestHub built-in skill names that must stay free prior to test-hub import. */
export const RESERVED_TEST_HUB_SKILL_NAMES: ReadonlySet<string> = new Set([
  'mobile_app_discovery',
  'solidx_native_app_discovery',
  'solidx_ui_discovery',
  'test_hub_application_documents',
  'test_hub_coverage',
  'test_hub_mobile_authoring',
  'test_hub_repo_intelligence',
  'test_hub_scenario_discovery',
  'test_hub_scenario_healer',
  'test_hub_scenarios',
  'test_hub_security',
  'test_hub_ui_authoring',
  'testing_scenarios',
  'web_ui_discovery',
]);

const RESERVED_CATALOG_NAMES: Record<AgentHubCatalogKind, ReadonlySet<string>> = {
  agentToolRegistry: RESERVED_TEST_HUB_TOOL_NAMES,
  agentSkillRegistry: RESERVED_TEST_HUB_SKILL_NAMES,
};

export function isReservedSystemAgentName(name: unknown): boolean {
  return RESERVED_SYSTEM_AGENT_NAMES.has(normalizeAgentHubName(name));
}

export function isReservedTestHubCatalogName(kind: AgentHubCatalogKind, name: unknown): boolean {
  const normalized = normalizeAgentHubName(name);
  return RESERVED_CATALOG_NAMES[kind].has(normalized) || normalized.startsWith('test_hub_');
}

export function assertNotReservedSystemAgentName(name: unknown): void {
  if (isReservedSystemAgentName(name)) {
    throw new BadRequestException(`Agent name "${String(name).trim()}" is reserved for system agents.`);
  }
}

export function assertCatalogEntryAllowed(
  kind: AgentHubCatalogKind,
  payload: Record<string, any> | undefined,
  existingName?: unknown,
): void {
  if (!payload) return;
  if (normalizeAgentHubName(payload.type) === 'solidx') {
    throw new BadRequestException(`SolidX ${kind} records cannot be created or assigned type "solidx".`);
  }
  if ('name' in payload && payload.name !== undefined) {
    const incomingName = normalizeAgentHubName(payload.name);
    const currentName = existingName === undefined ? undefined : normalizeAgentHubName(existingName);
    if (incomingName !== currentName && isReservedTestHubCatalogName(kind, payload.name)) {
      throw new BadRequestException(`Name "${String(payload.name).trim()}" is reserved for built-in ${kind} definitions.`);
    }
  }
}
