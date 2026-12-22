import { ERROR_MESSAGES } from 'src/constants/error-messages';
import { MigrationError, toMigrationError } from './migration-error';

describe('toMigrationError', () => {
  it('maps a missing S3 bucket', () => {
    const err = toMigrationError({ name: 'NoSuchBucket', message: 'x' }, 'target', 'bucket "b"');
    expect(err.code).toBe('BUCKET_NOT_FOUND');
  });

  it('reports a permission error as a read problem on the source and a write problem on the target', () => {
    expect(toMigrationError({ name: 'AccessDenied' }, 'source', 'a').code).toBe('SOURCE_READ_DENIED');
    expect(toMigrationError({ name: 'AccessDenied' }, 'target', 'a').code).toBe('TARGET_WRITE_DENIED');
    expect(toMigrationError({ code: 'EACCES', message: 'x' }, 'target', 'a').code).toBe('TARGET_WRITE_DENIED');
    expect(toMigrationError({ $metadata: { httpStatusCode: 403 } }, 'source', 'a').code).toBe('SOURCE_READ_DENIED');
  });

  it('reports a refused delete as DELETE_DENIED, on either side', () => {
    expect(toMigrationError({ name: 'AccessDenied' }, 'target', 'a', 'delete').code).toBe('DELETE_DENIED');
    expect(toMigrationError({ name: 'AccessDenied' }, 'source', 'a', 'delete').code).toBe('DELETE_DENIED');
  });

  it('maps a full disk', () => {
    expect(toMigrationError({ code: 'ENOSPC', message: 'x' }, 'target', 'a').code).toBe('DISK_FULL');
  });

  it('maps missing S3 credentials', () => {
    const err = toMigrationError(new Error('S3 Client not initialized. Please check the S3 configuration.'), 'target', 'a');
    expect(err.code).toBe('S3_CREDENTIALS_MISSING');
    expect(err.message).toContain('S3_AWS_ACCESS_KEY');
  });

  it('maps Azure access errors like S3 ones, keeping the phase-specific codes', () => {
    for (const denied of [{ statusCode: 403 }, { code: 'AuthorizationPermissionMismatch' }, { code: 'AuthorizationFailure' }]) {
      expect(toMigrationError(denied, 'source', 'a').code).toBe('SOURCE_READ_DENIED');
      expect(toMigrationError(denied, 'target', 'a').code).toBe('TARGET_WRITE_DENIED');
      const del = toMigrationError(denied, 'target', 'a', 'delete');
      expect(del.code).toBe('DELETE_DENIED');
      expect(del.message).toContain('Storage Blob Data Contributor');
    }
  });

  it('maps a missing Azure container', () => {
    expect(toMigrationError({ code: 'ContainerNotFound', statusCode: 404, message: 'x' }, 'target', 'container "c"').code).toBe('BUCKET_NOT_FOUND');
  });

  it('maps an unconfigured Azure account or unavailable identity', () => {
    const notConfigured = toMigrationError(new Error(ERROR_MESSAGES.AZURE_STORAGE_NOT_CONFIGURED), 'target', 'a');
    expect(notConfigured.code).toBe('AZURE_CREDENTIALS_MISSING');
    expect(notConfigured.message).toContain('AZURE_STORAGE_CONNECTION_STRING');
    const unavailable = toMigrationError(Object.assign(new Error('no cred'), { name: 'CredentialUnavailableError' }), 'source', 'a');
    expect(unavailable.code).toBe('AZURE_CREDENTIALS_MISSING');
  });

  it('keeps an existing MigrationError as it is', () => {
    const original = new MigrationError('SIZE_MISMATCH', 'bad size');
    expect(toMigrationError(original, 'target', 'a')).toBe(original);
  });

  it('falls back to UNKNOWN and keeps the original message and subject', () => {
    const err = toMigrationError(new Error('boom'), 'target', 'file "a.png"');
    expect(err.code).toBe('UNKNOWN');
    expect(err.message).toBe('boom (file "a.png")');
  });
});
