import { ERROR_MESSAGES } from 'src/constants/error-messages';

export type MigrationErrorCode =
  | 'SOURCE_NOT_FOUND'
  | 'SOURCE_READ_DENIED'
  | 'TARGET_WRITE_DENIED'
  | 'TARGET_KEY_CONFLICT'
  | 'SIZE_MISMATCH'
  | 'BUCKET_NOT_FOUND'
  | 'DISK_FULL'
  | 'PROVIDER_MISCONFIGURED'
  | 'INVALID_FILE_KEY'
  | 'DELETE_DENIED'
  | 'S3_CREDENTIALS_MISSING'
  | 'AZURE_CREDENTIALS_MISSING'
  | 'ROW_DELETED_DURING_MIGRATION'
  | 'UNKNOWN';

/** An error with a stable code and a message an admin can act on. */
export class MigrationError extends Error {
  constructor(readonly code: MigrationErrorCode, message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'MigrationError';
  }
}

export type StorageRole = 'source' | 'target';
export type StorageOperation = 'read' | 'write' | 'delete';

/**
 * Turns a failure from the disk, S3 or Azure layer into a MigrationError.
 * `role` decides whether a permission error means the source could not be read or the
 * target could not be written (or, for operation "delete", that deleting is not allowed).
 * `subject` is a readable description of the file or bucket.
 */
export function toMigrationError(
  error: unknown,
  role: StorageRole,
  subject: string,
  operation: StorageOperation = role === 'source' ? 'read' : 'write',
): MigrationError {
  if (error instanceof MigrationError) {
    return error;
  }

  const err = error as any;
  const message: string = err?.message ?? String(error);

  if (message === ERROR_MESSAGES.S3_CLIENT_NOT_INITIALIZED) {
    return new MigrationError(
      'S3_CREDENTIALS_MISSING',
      'S3_AWS_ACCESS_KEY and S3_AWS_SECRET_KEY must be set to migrate to or from S3.',
      error,
    );
  }
  if (message === ERROR_MESSAGES.AZURE_STORAGE_NOT_CONFIGURED || err?.name === 'CredentialUnavailableError') {
    return new MigrationError(
      'AZURE_CREDENTIALS_MISSING',
      'Azure Blob Storage is not configured. Set AZURE_STORAGE_CONNECTION_STRING, or AZURE_STORAGE_ACCOUNT_NAME with AZURE_STORAGE_ACCOUNT_KEY or an Azure identity, to migrate to or from Azure.',
      error,
    );
  }
  if (err?.code === 'ContainerNotFound') {
    return new MigrationError('BUCKET_NOT_FOUND', `Container for ${subject} does not exist. Check the provider's bucketName.`, error);
  }
  if (err?.name === 'NoSuchBucket') {
    return new MigrationError('BUCKET_NOT_FOUND', `Bucket for ${subject} does not exist. Check the bucket name and region.`, error);
  }
  const azureAccessDenied = err?.statusCode === 403 || err?.code === 'AuthorizationPermissionMismatch' || err?.code === 'AuthorizationFailure';
  if (err?.name === 'AccessDenied' || err?.$metadata?.httpStatusCode === 403 || err?.code === 'EACCES' || azureAccessDenied) {
    if (operation === 'delete') {
      return new MigrationError('DELETE_DENIED', `Cannot delete ${subject}: access denied. Check the provider's permissions allow deleting files (for S3, s3:DeleteObject; for Azure, the Storage Blob Data Contributor role).`, error);
    }
    return role === 'source'
      ? new MigrationError('SOURCE_READ_DENIED', `Cannot read ${subject}: access denied. Check the permissions for the source provider.`, error)
      : new MigrationError('TARGET_WRITE_DENIED', `Cannot write ${subject}: access denied. Check the permissions for the target provider.`, error);
  }
  if (err?.code === 'ENOSPC') {
    return new MigrationError('DISK_FULL', `No disk space left while writing ${subject}.`, error);
  }
  if (err?.code === 'EEXIST') {
    return new MigrationError('TARGET_KEY_CONFLICT', `Cannot publish ${subject}: the target already exists or changed during the copy.`, error);
  }
  return new MigrationError('UNKNOWN', `${message} (${subject})`, error);
}
