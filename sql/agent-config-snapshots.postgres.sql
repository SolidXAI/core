-- AgentHub published configurations (Phase 2).
-- Core also adds these columns at start-up (AgentRegistryService.onModuleInit); this script is for
-- installations that apply schema changes by hand. Safe to run more than once.
ALTER TABLE "ss_agent_config_version" ADD COLUMN IF NOT EXISTS "config" text NULL;
ALTER TABLE "ss_agent_config_version" ADD COLUMN IF NOT EXISTS "config_checksum" varchar NULL;
ALTER TABLE "ss_agent_registry" ADD COLUMN IF NOT EXISTS "published_version_id" integer NULL;
-- Draft preview workers (P2-9).
ALTER TABLE "ss_agent_process" ADD COLUMN IF NOT EXISTS "preview_user_id" integer NULL;
ALTER TABLE "ss_agent_process" ADD COLUMN IF NOT EXISTS "preview_checksum" varchar NULL;
