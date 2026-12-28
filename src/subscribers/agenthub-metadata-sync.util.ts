import { Logger } from '@nestjs/common';
import * as fs from 'fs/promises';
import { SOLID_CORE_MODULE_NAME } from 'src/constants';
import { ModuleMetadataHelperService } from 'src/helpers/module-metadata-helper.service';

const metadataFileQueues = new Map<string, Promise<unknown>>();

/**
 * Runs `work` once every earlier work on this file is done. Each change reads, edits and rewrites the whole
 * file, so changes that overlap lose each other's edits or leave broken JSON behind. Do not nest calls for one file.
 */
export async function withMetadataFileLock<T>(filePath: string, work: () => Promise<T>): Promise<T> {
    const previous = metadataFileQueues.get(filePath) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(work);
    metadataFileQueues.set(filePath, current);
    try {
        return await current;
    } finally {
        if (metadataFileQueues.get(filePath) === current) metadataFileQueues.delete(filePath);
    }
}

export async function updateModuleMetadataJson(
    moduleName: string | undefined,
    helper: ModuleMetadataHelperService,
    logger: Logger,
    update: (metadata: any) => boolean,
): Promise<void> {
    if (!moduleName || moduleName === SOLID_CORE_MODULE_NAME) return;

    const filePath = await helper.getModuleMetadataFilePath(moduleName);
    await withMetadataFileLock(filePath, async () => {
        try {
            await fs.access(filePath);
        } catch {
            logger.error(`Module metadata file not found: ${filePath}`);
            return;
        }

        const metadata = await helper.getModuleMetadataConfiguration(filePath);
        if (!metadata) throw new Error(`Module metadata could not be read: ${filePath}`);
        if (update(metadata)) await fs.writeFile(filePath, JSON.stringify(metadata, null, 2));
    });
}

export async function syncEntityTagsToModuleMetadataJson(
    moduleName: string | undefined,
    metadataKey: 'agenthubAgents' | 'agenthubSkills' | 'agenthubTools',
    entityName: string,
    tags: Array<{ name: string }>,
    helper: ModuleMetadataHelperService,
    logger: Logger,
): Promise<void> {
    await updateModuleMetadataJson(moduleName, helper, logger, (metadata) => {
        const entries = metadata[metadataKey];
        if (!Array.isArray(entries)) return false;
        const entity = entries.find((item: { name?: string }) => item.name === entityName);
        if (!entity) return false;

        const tagNames = tags.map((tag) => tag.name).sort();
        if (JSON.stringify(entity.tags ?? []) === JSON.stringify(tagNames)) return false;
        entity.tags = tagNames;
        return true;
    });
}
