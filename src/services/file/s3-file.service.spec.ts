import { Readable } from 'stream';
import { S3Client } from '@aws-sdk/client-s3';

jest.mock('@aws-sdk/client-s3', () => {
  const actual = jest.requireActual('@aws-sdk/client-s3');
  return {
    ...actual,
    S3Client: jest.fn().mockImplementation((config) => new actual.S3Client(config)),
  };
});

const uploadOptions: any[] = [];
jest.mock('@aws-sdk/lib-storage', () => ({
  Upload: jest.fn().mockImplementation((options: any) => {
    uploadOptions.push(options);
    return { done: jest.fn().mockResolvedValue({}) };
  }),
}));

import { S3FileService } from './s3-file.service';

const GiB = 1024 * 1024 * 1024;

describe('S3FileService', () => {
  let send: jest.Mock;
  let service: S3FileService;

  beforeEach(() => {
    uploadOptions.length = 0;
    send = jest.fn();
    service = new S3FileService();
    // Fake client so no real AWS call is possible.
    (service as any).s3ClientCache.set('ap-south-1', { send });
  });

  describe('credential discovery', () => {
    let originalEnv: NodeJS.ProcessEnv;
    let client: S3Client;

    beforeEach(() => {
      service = new S3FileService();
      originalEnv = process.env;
      process.env = { ...originalEnv, S3_AWS_REGION_NAME: 'eu-west-1' };
      for (const key of [
        'S3_AWS_ACCESS_KEY', 'S3_AWS_SECRET_KEY', 'S3_AWS_SESSION_TOKEN',
        'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE',
      ]) {
        delete process.env[key];
      }
      jest.mocked(S3Client).mockClear();
    });

    afterEach(() => {
      client?.destroy();
      process.env = originalEnv;
    });

    const initialize = () => {
      service.onModuleInit();
      client = (service as any).getS3Client();
      return client;
    };

    it('prefers the complete legacy S3 key pair over standard IAM credentials', async () => {
      process.env.S3_AWS_ACCESS_KEY = 's3-key';
      process.env.S3_AWS_SECRET_KEY = 's3-secret';
      process.env.AWS_ACCESS_KEY_ID = 'iam-key';
      process.env.AWS_SECRET_ACCESS_KEY = 'iam-secret';
      process.env.AWS_SESSION_TOKEN = 'unrelated-iam-token';

      await expect(initialize().config.credentials()).resolves.toMatchObject({
        accessKeyId: 's3-key', secretAccessKey: 's3-secret',
      });
      expect(await client.config.credentials()).not.toHaveProperty('sessionToken');
    });

    it('supports temporary credentials through the S3 session token', async () => {
      process.env.S3_AWS_ACCESS_KEY = 's3-key';
      process.env.S3_AWS_SECRET_KEY = 's3-secret';
      process.env.S3_AWS_SESSION_TOKEN = 's3-token';

      await expect(initialize().config.credentials()).resolves.toMatchObject({
        accessKeyId: 's3-key', secretAccessKey: 's3-secret', sessionToken: 's3-token',
      });
    });

    it('discovers standard IAM environment credentials with their session token', async () => {
      process.env.AWS_ACCESS_KEY_ID = 'iam-key';
      process.env.AWS_SECRET_ACCESS_KEY = 'iam-secret';
      process.env.AWS_SESSION_TOKEN = 'iam-token';

      await expect(initialize().config.credentials()).resolves.toMatchObject({
        accessKeyId: 'iam-key', secretAccessKey: 'iam-secret', sessionToken: 'iam-token',
      });
      expect(S3Client).toHaveBeenCalledWith({ region: 'eu-west-1' });
    });

    it.each(['S3_AWS_ACCESS_KEY', 'S3_AWS_SECRET_KEY'])('falls back without mixing a partial %s with IAM keys', async (key) => {
      process.env[key] = 'incomplete-s3-value';
      process.env.AWS_ACCESS_KEY_ID = 'iam-key';
      process.env.AWS_SECRET_ACCESS_KEY = 'iam-secret';

      await expect(initialize().config.credentials()).resolves.toMatchObject({
        accessKeyId: 'iam-key', secretAccessKey: 'iam-secret',
      });
      expect(S3Client).toHaveBeenCalledWith({ region: 'eu-west-1' });
    });

    it('initializes without environment keys and leaves role/profile discovery to the SDK', () => {
      initialize();
      expect(S3Client).toHaveBeenCalledWith({ region: 'eu-west-1' });
      expect(typeof client.config.credentials).toBe('function');
      expect((service as any).getS3Client()).toBe(client);
      expect(S3Client).toHaveBeenCalledTimes(1);
    });

    it('can create a client lazily with a per-request region and no environment keys', () => {
      delete process.env.S3_AWS_REGION_NAME;
      service.onModuleInit();
      expect(S3Client).not.toHaveBeenCalled();
      client = (service as any).getS3Client('ap-south-1');
      expect(S3Client).toHaveBeenCalledWith({ region: 'ap-south-1' });
    });
  });

  describe('bucketExists', () => {
    const options = { region: 'ap-south-1' };

    it('is true when the bucket answers', async () => {
      send.mockResolvedValue({});
      await expect(service.bucketExists('a', options)).resolves.toBe(true);
    });

    it('is false when the bucket is missing or in another region', async () => {
      send.mockRejectedValueOnce({ name: 'NotFound', $metadata: { httpStatusCode: 404 } });
      send.mockRejectedValueOnce({ name: 'PermanentRedirect', $metadata: { httpStatusCode: 301 } });
      await expect(service.bucketExists('a', options)).resolves.toBe(false);
      await expect(service.bucketExists('a', options)).resolves.toBe(false);
    });

    it('throws permission errors instead of calling the bucket missing', async () => {
      send.mockRejectedValue({ name: 'AccessDenied', $metadata: { httpStatusCode: 403 } });
      await expect(service.bucketExists('a', options)).rejects.toMatchObject({ name: 'AccessDenied' });
    });
  });

  describe('writeStream part size', () => {
    const write = (contentLength?: number) =>
      service.writeStream('bucket:key', Readable.from([Buffer.from('x')]), { region: 'ap-south-1', contentLength });

    it('uses 8 MiB parts when the size is unknown', async () => {
      await write();
      expect(uploadOptions[0].partSize).toBe(8 * 1024 * 1024);
    });

    it('uses larger parts for very large files so the upload stays within 10,000 parts', async () => {
      await write(200 * GiB);
      expect(uploadOptions[0].partSize).toBeGreaterThan(8 * 1024 * 1024);
      expect(Math.ceil((200 * GiB) / uploadOptions[0].partSize)).toBeLessThanOrEqual(10000);
    });
  });
});
