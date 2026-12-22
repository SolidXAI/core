import { ConfigService } from '@nestjs/config';
import { FieldMetadata } from 'src/entities/field-metadata.entity';
import { MediaStorageProviderMetadata } from 'src/entities/media-storage-provider-metadata.entity';
import { SettingService } from 'src/services/setting.service';
import { resolveDiskMediaPath } from 'src/services/file/media-storage-paths';
import { normalizeUploadedFileName } from 'src/constants/media-file-types';

// Keeps the joined path well clear of filesystem NAME_MAX (255 on ext4/APFS) once the
// multer hash prefix and separator are added.
const MAX_STORED_FILE_NAME_LENGTH = 150;


export interface MediaRecordCreateInput {
  entityId: number;
  modelMetadataId: number;
  mediaStorageProviderMetadataId: number;
  fieldMetadataId: number;
  relativeUri: string;
  mimeType?: string;
  fileSize?: number;
  originalFileName?: string;
}

/**
 * Reduces a client-supplied name to something safe to interpolate into a filesystem path.
 * `originalname` is fully attacker-controlled, so without this a name like
 * `../../../../tmp/pwned.png` escapes the media storage directory entirely - the multer hash
 * prefix does not contain it, because the leading `..` simply cancels the prefix segment.
 *
 * Everything outside a conservative allowlist becomes `_`; the result can never contain a
 * path separator, so the joined path always stays inside the storage root.
 */
export function sanitizeStoredMediaFileName(originalName?: string | null): string {
  const sanitized = normalizeUploadedFileName(originalName)
    .replace(/[^A-Za-z0-9._-]/g, '_')
    // Collapse any run of dots so no `..` segment can survive.
    .replace(/\.{2,}/g, '.')
    .replace(/^[._-]+/, '')
    .slice(0, MAX_STORED_FILE_NAME_LENGTH);

  return sanitized || 'file';
}

// Builds the stored file name format shared by media storage implementations.
export function buildStoredMediaFileName(file: Pick<Express.Multer.File, 'filename' | 'originalname'>): string {
  return `${file.filename}-${sanitizeStoredMediaFileName(file.originalname)}`;
}

// Resolves the on-disk path for a media file based on provider visibility. Disk locations
// come from env (see media-storage-paths.ts) so they always match what the public media
// handler serves; the settingService argument is kept only for signature compatibility.
export function buildDiskMediaPath(
  fileName: string,
  _settingService: Pick<SettingService, 'getConfigValue'>,
  storageProvider?: Pick<MediaStorageProviderMetadata, 'localPath' | 'isPublic'>,
): string {
  return resolveDiskMediaPath(fileName, storageProvider?.isPublic !== false);
}

// Returns the S3 region from the provider when present, otherwise falls back to app config.
export function getEffectiveS3Region(configService: Pick<ConfigService, 'get'>, providerRegion?: string): string | undefined {
  return providerRegion || configService.get<string>('S3_AWS_REGION_NAME');
}

// Resolves the effective public/private flag for a media storage provider.
export function resolveMediaIsPublic(storageProvider?: Pick<MediaStorageProviderMetadata, 'isPublic'>): boolean | undefined {
  if (!storageProvider) {
    return undefined;
  }

  return storageProvider.isPublic !== false;
}

// Builds the shared media record payload used before saving media metadata to the database.
export function buildMediaRecordCreateInput(
  entityId: number,
  mediaFieldMetadata: Pick<FieldMetadata, 'id' | 'model'> & { model: { id: number } },
  storageProvider: Pick<MediaStorageProviderMetadata, 'id'>,
  overrides: Pick<MediaRecordCreateInput, 'relativeUri'>
    & Partial<Omit<MediaRecordCreateInput, 'entityId' | 'modelMetadataId' | 'mediaStorageProviderMetadataId' | 'fieldMetadataId' | 'relativeUri'>>,
): MediaRecordCreateInput {
  return {
    entityId,
    modelMetadataId: mediaFieldMetadata.model.id,
    mediaStorageProviderMetadataId: storageProvider.id,
    fieldMetadataId: mediaFieldMetadata.id,
    ...overrides,
  };
}

// Passes the source through unchanged while counting its bytes, so the size is known
// without buffering the file or asking the storage service for it afterwards.
export async function* countBytes(source: AsyncIterable<Buffer | string>, onBytes: (count: number) => void) {
    for await (const chunk of source) {
        onBytes(chunk.length);
        yield chunk;
    }
}
