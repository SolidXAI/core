-- AgentHub published configurations (Phase 2).
-- Core also adds these columns at start-up (AgentRegistryService.onModuleInit); this script is for
-- installations that apply schema changes by hand. Safe to run more than once.
IF COL_LENGTH('ss_agent_config_version', 'config') IS NULL
    ALTER TABLE [ss_agent_config_version] ADD [config] nvarchar(max) NULL;
IF COL_LENGTH('ss_agent_config_version', 'config_checksum') IS NULL
    ALTER TABLE [ss_agent_config_version] ADD [config_checksum] nvarchar(255) NULL;
IF COL_LENGTH('ss_agent_registry', 'published_version_id') IS NULL
    ALTER TABLE [ss_agent_registry] ADD [published_version_id] int NULL;
-- Draft preview workers (P2-9).
IF COL_LENGTH('ss_agent_process', 'preview_user_id') IS NULL
    ALTER TABLE [ss_agent_process] ADD [preview_user_id] int NULL;
IF COL_LENGTH('ss_agent_process', 'preview_checksum') IS NULL
    ALTER TABLE [ss_agent_process] ADD [preview_checksum] nvarchar(255) NULL;
