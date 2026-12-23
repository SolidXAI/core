import { Injectable, Logger } from "@nestjs/common";
import { FieldMetadata } from "src/entities/field-metadata.entity";
import { Media } from "src/entities/media.entity";
import { MediaStorageProvider } from "src/interfaces";
import { AzureBlobFileService, DiskFileService } from "src/services/file";
import { Readable } from "stream";
import { MediaRepository } from "src/repository/media.repository";
import { MediaDownloadUrlService } from "src/services/media-download-url.service";
import { MediaFileStorageService } from "src/services/media-file-storage.service";
import {
buildMediaRecordCreateInput,
buildStoredMediaFileName,
countBytes,
MediaRecordCreateInput,
} from "src/services/media-storage.utils";

@Injectable()
export class FileAzureBlobStorageProvider<T> implements MediaStorageProvider<T> {
    private logger = new Logger(FileAzureBlobStorageProvider.name);

    constructor(
        readonly diskFileService: DiskFileService,
        readonly azureBlobFileService: AzureBlobFileService,
        readonly mediaRepository: MediaRepository,
        private readonly mediaDownloadUrlService: MediaDownloadUrlService,
        private readonly mediaFileStorageService: MediaFileStorageService,
    ) { }

    async storeStreams(streamPairs: [Readable, string, { mimeType?: string; originalFileName?: string }?][], entity: T, mediaFieldMetadata: FieldMetadata): Promise<Media[]> {
        const entityId = this.getSupportedEntityId(entity);
        const result: Media[] = [];
        const storageProvider = mediaFieldMetadata.mediaStorageProvider;
        const container = this.getContainer(storageProvider);

        for (const [stream, fileName, extraMeta] of streamPairs) {
            const objectPath = `${container}:${fileName}`;

            // Staged block upload; the file is never fully held in memory.
            let fileSize = 0;
            const counted = Readable.from(countBytes(stream, count => { fileSize += count; }));
            await this.azureBlobFileService.writeStream(objectPath, counted, { contentType: extraMeta?.mimeType });

            const mediaEntity = await this.createMediaOrRemoveObject(objectPath,
                buildMediaRecordCreateInput(entityId, mediaFieldMetadata, storageProvider, {
                    relativeUri: fileName,
                    fileSize,
                    mimeType: extraMeta?.mimeType,
                    originalFileName: extraMeta?.originalFileName,
                })
            );
            result.push(mediaEntity);
            this.logger.debug(`Stored media with`, mediaEntity);
        }
        return result;
    }

    async retrieve(entity: T, mediaFieldMetadata: FieldMetadata): Promise<Media[]> {
        const entityId = this.getSupportedEntityId(entity);
        // @ts-ignore
        const media = await this.mediaRepository.findByEntityIdAndFieldIdAndModelMetadataId(entityId, mediaFieldMetadata.id, mediaFieldMetadata.model.id, ['mediaStorageProviderMetadata']);

        // Public containers get the plain blob URL, private ones a SAS URL (see MediaDownloadUrlService).
        for (const m of media) {
            m['_full_url'] = await this.mediaDownloadUrlService.buildFullUrl(m);
        }

        return media;
    }

    async store(files: Express.Multer.File[], entity: T, mediaFieldMetadata: FieldMetadata): Promise<Media[]> {
        const entityId = this.getSupportedEntityId(entity);
        const result: Media[] = [];
        const storageProvider = mediaFieldMetadata.mediaStorageProvider;
        const container = this.getContainer(storageProvider);

        for (const file of files) {
            const fileName = buildStoredMediaFileName(file);
            const objectPath = `${container}:${fileName}`;

            // Stream the uploaded temp file to Azure so large files are not loaded into memory
            await this.azureBlobFileService.writeStream(objectPath, await this.diskFileService.readStream(file.path), { contentType: file.mimetype, contentLength: file.size });

            // Delete temp file from disk
            await this.diskFileService.delete(file.path);

            // Create an entry in the media table
            const mediaEntity = await this.createMediaOrRemoveObject(objectPath,
                buildMediaRecordCreateInput(entityId, mediaFieldMetadata, storageProvider, {
                    relativeUri: fileName,
                    mimeType: file.mimetype,
                    fileSize: file.size,
                    originalFileName: file.originalname,
                })
            );
            result.push(mediaEntity);
            this.logger.debug(`Stored media with`, mediaEntity);
        };
        return result;
    }

    async delete(entity: T, mediaFieldMetadata: FieldMetadata): Promise<void> {
        const entityId = this.getSupportedEntityId(entity);
        const fieldProvider = mediaFieldMetadata.mediaStorageProvider;

        // @ts-ignore
        const existingMedia = await this.mediaRepository.findByEntityIdAndFieldIdAndModelMetadataId(entityId, mediaFieldMetadata.id, mediaFieldMetadata.model.id, ['mediaStorageProviderMetadata']);
        // @ts-ignore
        await this.mediaRepository.deleteByEntityIdAndFieldIdAndModelMetadataId(entityId, mediaFieldMetadata.id, mediaFieldMetadata.model.id);
        for (const media of existingMedia) {
            // Each row's file lives where its own provider says, which may differ from the field's provider.
            await this.mediaFileStorageService.deleteFile(media, media.mediaStorageProviderMetadata || fieldProvider);
        }
    }

    // If saving the media row fails after the upload, remove the uploaded blob so it is not orphaned.
    private async createMediaOrRemoveObject(objectPath: string, input: MediaRecordCreateInput): Promise<Media> {
        try {
            return await this.mediaRepository.createMedia(input) as unknown as Media;
        } catch (error) {
            await this.azureBlobFileService.delete(objectPath).catch((cleanupError: any) =>
                this.logger.warn(`Could not remove ${objectPath} after its media record failed to save: ${cleanupError?.message ?? cleanupError}`));
            throw error;
        }
    }

    async deleteByMediaRecord(media: Media): Promise<void> {
        const storageProvider = media?.mediaStorageProviderMetadata;
        if (!storageProvider) {
            throw new Error(`mediaStorageProviderMetadata is not populated for media id ${media?.id ?? 'unknown'}`);
        }
        if (!storageProvider?.bucketName || !media?.relativeUri) {
            return;
        }
        await this.azureBlobFileService.delete(`${storageProvider.bucketName}:${media.relativeUri}`);
    }

    // For Azure the provider's bucketName column holds the container.
    private getContainer(storageProvider: { name?: string; bucketName?: string }): string {
        if (!storageProvider?.bucketName) {
            throw new Error(`Media storage provider "${storageProvider?.name}" has no container (bucketName) set.`);
        }
        return storageProvider.bucketName;
    }

    private getSupportedEntityId(entity: T): number {
        // MediaService.upload passes a plain { id }, and id is 0 until the media is linked to a record.
        const id = (entity as any)?.id;
        if (id === undefined || id === null) {
            throw new Error("Entity must have an id");
        }

        return id;
    }
}
