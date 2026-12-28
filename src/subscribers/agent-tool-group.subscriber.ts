import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import * as fs from 'fs/promises';
import { DataSource, EntityManager, EntitySubscriberInterface, InsertEvent, RemoveEvent, SoftRemoveEvent, UpdateEvent } from 'typeorm';
import { SOLID_CORE_MODULE_NAME } from 'src/constants';
import { AgentToolGroup } from 'src/entities/agent-tool-group.entity';
import { ModuleMetadataHelperService } from 'src/helpers/module-metadata-helper.service';
import { parseConfiguration } from 'src/helpers/agent-tool-group-configuration';
import { withMetadataFileLock } from './agenthub-metadata-sync.util';

@Injectable()
export class AgentToolGroupSubscriber implements EntitySubscriberInterface<AgentToolGroup> {
    private readonly logger = new Logger(AgentToolGroupSubscriber.name);
    private readonly previousGroups = new Map<number, { name: string; moduleName?: string }>();
    private readonly deletedGroups = new Map<number, { name: string; moduleName?: string }>();

    constructor(
        @InjectDataSource() private readonly dataSource: DataSource,
        private readonly moduleMetadataHelperService: ModuleMetadataHelperService,
    ) {
        this.dataSource.subscribers.push(this);
    }

    listenTo() {
        return AgentToolGroup;
    }

    async afterInsert(event: InsertEvent<AgentToolGroup>): Promise<void> {
        const solidCliRunning = process.env.SOLID_CLI_RUNNING || "false";
        if (solidCliRunning === "true") {
            return;
        }

        const group = await this.getGroup(event.manager, event.entity?.id);
        if (group && !group.deletedAt) await this.writeGroup(group);
    }

    async beforeUpdate(event: UpdateEvent<AgentToolGroup>): Promise<void> {
        const solidCliRunning = process.env.SOLID_CLI_RUNNING || "false";
        if (solidCliRunning === "true") {
            return;
        }

        const id = event.entity?.id ?? event.databaseEntity?.id;
        if (!id) return;
        const group = await event.manager.getRepository(AgentToolGroup).findOne({
            where: { id },
            relations: { module: true },
            withDeleted: true,
        });
        if (group) this.previousGroups.set(id, { name: group.name, moduleName: group.module?.name });
    }

    async afterUpdate(event: UpdateEvent<AgentToolGroup>): Promise<void> {
        const solidCliRunning = process.env.SOLID_CLI_RUNNING || "false";
        if (solidCliRunning === "true") {
            return;
        }

        const id = event.entity?.id ?? event.databaseEntity?.id;
        if (!id) return;
        const previous = this.previousGroups.get(id);
        this.previousGroups.delete(id);

        const group = await this.getGroup(event.manager, id);
        if (!group) return;
        if (group.deletedAt) {
            await this.removeGroup(group.module?.name, group.name);
            return;
        }
        await this.writeGroup(group);

        if (previous && (previous.name !== group.name || previous.moduleName !== group.module?.name)) {
            await this.removeGroup(previous.moduleName, previous.name);
        }
    }

    async beforeRemove(event: RemoveEvent<AgentToolGroup>): Promise<void> {
        const solidCliRunning = process.env.SOLID_CLI_RUNNING || "false";
        if (solidCliRunning === "true") {
            return;
        }

        await this.rememberDeletedGroup(event.manager, event.entity?.id ?? event.databaseEntity?.id ?? event.entityId);
    }

    async beforeSoftRemove(event: SoftRemoveEvent<AgentToolGroup>): Promise<void> {
        const solidCliRunning = process.env.SOLID_CLI_RUNNING || "false";
        if (solidCliRunning === "true") {
            return;
        }

        await this.rememberDeletedGroup(event.manager, event.entity?.id ?? event.databaseEntity?.id ?? event.entityId);
    }

    async afterRemove(event: RemoveEvent<AgentToolGroup>): Promise<void> {
        const solidCliRunning = process.env.SOLID_CLI_RUNNING || "false";
        if (solidCliRunning === "true") {
            return;
        }

        await this.removeDeletedGroup(event.entity?.id ?? event.databaseEntity?.id ?? event.entityId);
    }

    async afterSoftRemove(event: SoftRemoveEvent<AgentToolGroup>): Promise<void> {
        const solidCliRunning = process.env.SOLID_CLI_RUNNING || "false";
        if (solidCliRunning === "true") {
            return;
        }

        await this.removeDeletedGroup(event.entity?.id ?? event.databaseEntity?.id ?? event.entityId);
    }

    private async getGroup(manager: EntityManager, id?: number): Promise<AgentToolGroup | null> {
        if (!id) return null;
        return manager.getRepository(AgentToolGroup).findOne({
            where: { id },
            relations: { module: true, categories: true, tools: { module: true } },
            withDeleted: true,
        });
    }

    private async rememberDeletedGroup(manager: EntityManager, id?: number): Promise<void> {
        if (!id) return;
        const group = await manager.getRepository(AgentToolGroup).findOne({
            where: { id },
            relations: { module: true },
        });
        if (group) this.deletedGroups.set(id, { name: group.name, moduleName: group.module?.name });
    }

    private async removeDeletedGroup(id?: number): Promise<void> {
        if (!id) return;
        const group = this.deletedGroups.get(id);
        this.deletedGroups.delete(id);
        if (group) await this.removeGroup(group.moduleName, group.name);
    }

    /** Writes the group again after its tools or categories changed. */
    async writeGroupToMetadata(groupId: number, manager: EntityManager): Promise<void> {
        const solidCliRunning = process.env.SOLID_CLI_RUNNING || "false";
        if (solidCliRunning === "true") {
            return;
        }

        const group = await this.getGroup(manager, groupId);
        if (group && !group.deletedAt) await this.writeGroup(group);
    }

    private async writeGroup(group: AgentToolGroup): Promise<void> {
        const moduleName = group.module?.name;
        if (!moduleName) throw new Error(`Module not found for group ${group.name}`);
        if (moduleName === SOLID_CORE_MODULE_NAME) return;

        const filePath = await this.moduleMetadataHelperService.getModuleMetadataFilePath(moduleName);
        await withMetadataFileLock(filePath, async () => {
            let metadata: any;
            try {
                this.logger.warn(`METADATA READ START pid=${process.pid} at=${Date.now()} path=${filePath}`);
                metadata = JSON.parse(await fs.readFile(filePath, 'utf8'));
                this.logger.warn(`METADATA READ END pid=${process.pid} at=${Date.now()} path=${filePath}`);
            } catch (error: any) {
                this.logger.error(`Failed to read module metadata at ${filePath}: ${error?.message ?? error}`);
                return;
            }
            const groups = Array.isArray(metadata.agenthubToolGroups) ? metadata.agenthubToolGroups : [];
            const index = groups.findIndex((item: { name: string }) => item.name === group.name);
            // The saved values are not written: they differ per environment.
            const entry = {
                name: group.name,
                title: group.title,
                iconName: group.iconName,
                description: group.description,
                categories: (group.categories ?? []).map((category) => category.name).sort(),
                configurationSchema: parseConfiguration(group.configurationSchema) ?? null,
                // Tools of Solid Core are in no project file, so a seed could not find them.
                tools: (group.tools ?? []).filter((tool) => !tool.deletedAt && tool.module?.name !== SOLID_CORE_MODULE_NAME)
                    .map((tool) => tool.name).sort(),
                moduleUserKey: moduleName,
            };
            if (index === -1) groups.push(entry);
            else groups[index] = entry;
            metadata.agenthubToolGroups = groups;
            this.logger.warn(`METADATA WRITE START pid=${process.pid} at=${Date.now()} path=${filePath}`);
            await fs.writeFile(filePath, JSON.stringify(metadata, null, 2));
            this.logger.warn(`METADATA WRITE END pid=${process.pid} at=${Date.now()} path=${filePath}`);
        });
    }

    private async removeGroup(moduleName: string | undefined, name: string): Promise<void> {
        if (!moduleName || moduleName === SOLID_CORE_MODULE_NAME) return;
        const filePath = await this.moduleMetadataHelperService.getModuleMetadataFilePath(moduleName);
        await withMetadataFileLock(filePath, async () => {
            let metadata: any;
            try {
                this.logger.warn(`METADATA READ START pid=${process.pid} at=${Date.now()} path=${filePath}`);
                metadata = JSON.parse(await fs.readFile(filePath, 'utf8'));
                this.logger.warn(`METADATA READ END pid=${process.pid} at=${Date.now()} path=${filePath}`);
            } catch (error: any) {
                this.logger.error(`Failed to read module metadata at ${filePath}: ${error?.message ?? error}`);
                return;
            }
            if (!Array.isArray(metadata.agenthubToolGroups)) return;
            const groups = metadata.agenthubToolGroups.filter((group: { name?: string }) => group.name !== name);
            if (groups.length === metadata.agenthubToolGroups.length) return;
            metadata.agenthubToolGroups = groups;
            this.logger.warn(`METADATA WRITE START pid=${process.pid} at=${Date.now()} path=${filePath}`);
            await fs.writeFile(filePath, JSON.stringify(metadata, null, 2));
            this.logger.warn(`METADATA WRITE END pid=${process.pid} at=${Date.now()} path=${filePath}`);
        });
    }
}
