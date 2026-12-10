import { MediaMigrationJob } from 'src/entities/media-migration-job.entity';
import { MediaStorageProviderMetadata } from 'src/entities/media-storage-provider-metadata.entity';
import { MediaMigrationService } from './media-migration.service';
import { MigrationError } from './migration-error';

jest.mock('./media-migration-scope', () => ({
  scopedMediaQuery: jest.fn(() => {
    const query: any = {
      getCount: jest.fn().mockResolvedValue(0),
      getRawMany: jest.fn().mockResolvedValue([]),
    };
    for (const method of ['select', 'addSelect', 'groupBy', 'addGroupBy', 'andWhere']) {
      query[method] = jest.fn(() => query);
    }
    return query;
  }),
  countSharedRowsOutsideScope: jest.fn().mockResolvedValue(0),
  findMediaFieldsOnProvider: jest.fn().mockResolvedValue([]),
}));

describe('MediaMigrationService S3 preflight', () => {
  let service: MediaMigrationService;
  let originalEnv: NodeJS.ProcessEnv;
  let transfer: { assertBucketReachable: jest.Mock; probeWritable: jest.Mock };
  let jobs: { findOne: jest.Mock; create: jest.Mock; save: jest.Mock };
  let publisher: { publish: jest.Mock };
  const source = { id: 1, name: 'source', type: 'aws-s3', bucketName: 'source-bucket', region: 'eu-west-1' };
  const target = { id: 2, name: 'target', type: 'aws-s3', bucketName: 'target-bucket', region: 'eu-west-1' };
  const request = { sourceProviderId: source.id, targetProviderId: target.id };

  beforeEach(() => {
    originalEnv = process.env;
    process.env = { ...originalEnv };
    delete process.env.S3_AWS_ACCESS_KEY;
    delete process.env.S3_AWS_SECRET_KEY;
    transfer = {
      assertBucketReachable: jest.fn().mockResolvedValue(undefined),
      probeWritable: jest.fn().mockResolvedValue(undefined),
    };
    jobs = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn(input => input),
      save: jest.fn(async input => ({ ...input, id: 3 })),
    };
    const providers = { findOne: jest.fn(async ({ where }) => where.id === source.id ? source : target) };
    const dataSource = {
      getRepository: jest.fn(entity => {
        if (entity === MediaStorageProviderMetadata) return providers;
        if (entity === MediaMigrationJob) return jobs;
        throw new Error(`Unexpected repository: ${entity.name}`);
      }),
    };
    publisher = { publish: jest.fn().mockResolvedValue('message-id') };
    service = new MediaMigrationService(dataSource as any, transfer as any, { get: () => undefined } as any, publisher as any);
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('previews S3 migrations without custom keys and still checks both buckets', async () => {
    await expect(service.preview(request)).resolves.toMatchObject({ totalFiles: 0 });
    expect(transfer.assertBucketReachable).toHaveBeenCalledWith(
      expect.objectContaining({ bucket: 'source-bucket' }), 'source',
    );
    expect(transfer.assertBucketReachable).toHaveBeenCalledWith(
      expect.objectContaining({ bucket: 'target-bucket' }), 'target',
    );
    expect(transfer.probeWritable).not.toHaveBeenCalled();
  });

  it('creates and queues S3 migrations without custom keys after testing destination access', async () => {
    await expect(service.create(request)).resolves.toMatchObject({ id: 3, status: 'pending' });
    expect(transfer.probeWritable).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 's3', bucket: 'target-bucket', region: 'eu-west-1' }),
    );
    expect(publisher.publish).toHaveBeenCalledWith({ payload: { jobId: 3 } }, 'MediaMigrationPublisher');
  });

  it.each(['preview', 'create'] as const)('still rejects %s when bucket access fails', async method => {
    transfer.assertBucketReachable.mockRejectedValue(new MigrationError('SOURCE_READ_DENIED', 'Source bucket access denied.'));
    await expect(service[method](request)).rejects.toThrow('Source bucket access denied.');
    expect(transfer.probeWritable).not.toHaveBeenCalled();
    expect(jobs.save).not.toHaveBeenCalled();
    expect(publisher.publish).not.toHaveBeenCalled();
  });

  it('does not create or queue a job if the destination write probe fails', async () => {
    transfer.probeWritable.mockRejectedValue(new MigrationError('TARGET_WRITE_DENIED', 'Target write denied.'));
    await expect(service.create(request)).rejects.toThrow('Target write denied.');
    expect(jobs.save).not.toHaveBeenCalled();
    expect(publisher.publish).not.toHaveBeenCalled();
  });
});
