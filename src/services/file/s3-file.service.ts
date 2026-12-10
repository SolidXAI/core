import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  S3Client,
  S3ClientConfig,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  HeadBucketCommand,
  CopyObjectCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'stream';
import { IFileService, WriteOptions, CopyOptions, UrlOptions, ReadOptions, DeleteOptions, ExistsOptions } from './file-service.interface';
import { chooseMultipartPartSize } from './multipart-part-size';

/**
 * S3-based implementation of IFileService.
 * Handles file operations on AWS S3.
 *
 * Configuration via environment variables:
 * - S3_AWS_ACCESS_KEY: AWS access key ID
 * - S3_AWS_SECRET_KEY: AWS secret access key
 * - S3_AWS_SESSION_TOKEN: Optional session token for temporary S3 credentials
 * - AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY: Standard IAM credentials (SDK fallback)
 * - AWS_SESSION_TOKEN: Session token when standard IAM credentials are temporary
 * - AWS_PROFILE: Named AWS profile for SDK credential discovery (defaults to "default")
 * - S3_AWS_REGION_NAME: AWS region
 * - S3_DEFAULT_BUCKET: Default bucket used when path has no "bucket:" prefix
 *
 * A complete S3 key pair takes precedence. Otherwise the AWS SDK default credential
 * chain discovers credentials from standard AWS environment variables, shared profiles,
 * web identity, ECS task roles, or EC2 instance roles. Role credentials refresh automatically.
 * Credentials are resolved on first use; client initialization does not validate access.
 *
 * Named profile example in the application's .env (load before service initialization):
 *   AWS_PROFILE=development
 *   S3_AWS_REGION_NAME=eu-west-1
 * Use [development] in ~/.aws/credentials and [profile development] in ~/.aws/config.
 * Leave S3_AWS_ACCESS_KEY and S3_AWS_SECRET_KEY unset to use profile discovery;
 * a complete S3 key pair overrides AWS_PROFILE. The service still requires a region
 * via S3_AWS_REGION_NAME or per-request options, even when the profile has a region.
 *
 * Path format: "bucket:key" or just "key" (falls back to S3_DEFAULT_BUCKET)
 */
@Injectable()
export class S3FileService implements IFileService, OnModuleInit {
  private readonly logger = new Logger(S3FileService.name);
  private readonly s3ClientCache = new Map<string, S3Client>();
  private defaultRegion: string | null = null;
  private defaultBucket: string | null = null;
  private credentials: S3ClientConfig['credentials'];

  onModuleInit() {
    this.initializeS3Credentials();
  }

  private initializeS3Credentials(): void {
    const accessKeyId = process.env.S3_AWS_ACCESS_KEY;
    const secretAccessKey = process.env.S3_AWS_SECRET_KEY;
    this.credentials = accessKeyId && secretAccessKey
      ? {
          accessKeyId,
          secretAccessKey,
          ...(process.env.S3_AWS_SESSION_TOKEN ? { sessionToken: process.env.S3_AWS_SESSION_TOKEN } : {}),
        }
      : undefined;
    this.defaultRegion = process.env.S3_AWS_REGION_NAME || null;
    this.defaultBucket = process.env.S3_DEFAULT_BUCKET || null;

    if ((accessKeyId || secretAccessKey) && !this.credentials) {
      this.logger.warn('Incomplete S3 key pair ignored. Using the AWS SDK default credential provider chain.');
    }

    // Pre-initialize client for default region if available
    if (this.defaultRegion) {
      this.getOrCreateClient(this.defaultRegion);
      this.logger.log(`S3FileService initialized successfully with default region: ${this.defaultRegion}`);
    } else {
      this.logger.log('S3FileService initialized successfully (no default region, will use per-request region)');
    }
  }

  private getOrCreateClient(region: string): S3Client {
    let client = this.s3ClientCache.get(region);
    if (!client) {
      client = new S3Client({
        region,
        // Omitting credentials enables the SDK's refreshable default provider chain.
        ...(this.credentials ? { credentials: this.credentials } : {}),
      });
      this.s3ClientCache.set(region, client);
      this.logger.debug(`Created S3 client for region: ${region}`);
    }
    return client;
  }

  private getS3Client(region?: string): S3Client {
    const effectiveRegion = region || this.defaultRegion;
    if (!effectiveRegion) {
      throw new Error('S3 region not specified and no default region configured. Please provide a region or set S3_AWS_REGION_NAME environment variable.');
    }
    return this.getOrCreateClient(effectiveRegion);
  }

  /**
   * Parse path to extract bucket and key.
   * Format: "bucket:key" or just "key" (falls back to S3_DEFAULT_BUCKET)
   *
   * @param path - Path in format "bucket:key" or just "key"
   * @returns Object with bucket and key
   * @throws Error if no bucket can be resolved
   */
  private parsePath(path: string): { bucket: string; key: string } {
    const colonIndex = path.indexOf(':');
    if (colonIndex > 0 && colonIndex < path.length - 1) {
      return {
        bucket: path.substring(0, colonIndex),
        key: path.substring(colonIndex + 1),
      };
    }
    if (this.defaultBucket) {
      return { bucket: this.defaultBucket, key: path };
    }
    throw new Error(`Invalid S3 path format: "${path}". Expected format: "bucket:key" or set S3_DEFAULT_BUCKET environment variable.`);
  }

  /**
   * Read file contents as Buffer
   */
  async read(path: string, options?: ReadOptions): Promise<Buffer> {
    const s3Client = this.getS3Client(options?.region);
    const { bucket, key } = this.parsePath(path);

    const command = new GetObjectCommand({ Bucket: bucket, Key: key });
    const response = await s3Client.send(command);

    // Convert stream to buffer
    const stream = response.Body as Readable;
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  /**
   * Read file contents as a stream
   */
  async readStream(path: string, options?: ReadOptions): Promise<Readable> {
    const s3Client = this.getS3Client(options?.region);
    const { bucket, key } = this.parsePath(path);

    const command = new GetObjectCommand({ Bucket: bucket, Key: key });
    const response = await s3Client.send(command);

    return response.Body as Readable;
  }

  /**
   * Write data to S3
   * @returns Public URL of the uploaded file
   */
  async write(path: string, data: Buffer | string, options?: WriteOptions): Promise<string> {
    const region = options?.region || this.defaultRegion;
    const s3Client = this.getS3Client(region);
    const { bucket, key } = this.parsePath(path);

    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: typeof data === 'string' ? Buffer.from(data) : data,
      ContentType: options?.contentType,
    });

    await s3Client.send(command);
    this.logger.debug(`File uploaded to S3: ${bucket}/${key}`);
    return `https://${bucket}.s3.${region}.amazonaws.com/${key}`;
  }

  /**
   * Write a stream to S3
   * @returns Public URL of the uploaded file
   */
  async writeStream(path: string, stream: Readable, options?: WriteOptions): Promise<string> {
    const region = options?.region || this.defaultRegion;
    const s3Client = this.getS3Client(region);
    const { bucket, key } = this.parsePath(path);

    // Multipart upload: only ~partSize * queueSize bytes are held in memory at once,
    // and objects larger than the single PutObject limit (5 GB) are supported.
    const upload = new Upload({
      client: s3Client,
      params: {
        Bucket: bucket,
        Key: key,
        Body: stream,
        ContentType: options?.contentType,
      },
      queueSize: 4,
      partSize: chooseMultipartPartSize(options?.contentLength),
    });

    await upload.done();
    this.logger.debug(`File uploaded to S3 via stream: ${bucket}/${key}`);
    return `https://${bucket}.s3.${region}.amazonaws.com/${key}`;
  }

  /**
   * Whether the bucket exists and can be reached with the current credentials and region.
   * A permission problem is thrown, not reported as "missing".
   */
  async bucketExists(bucket: string, options?: ExistsOptions): Promise<boolean> {
    const s3Client = this.getS3Client(options?.region);
    try {
      await s3Client.send(new HeadBucketCommand({ Bucket: bucket }));
      return true;
    } catch (error: any) {
      const status = error.$metadata?.httpStatusCode;
      // 301 means the bucket lives in another region than the one used for the request.
      if (error.name === 'NotFound' || error.name === 'NoSuchBucket' || status === 404 || status === 301) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Get size and content type of an object without downloading it.
   * @returns null if the object does not exist
   */
  async stat(path: string, options?: ExistsOptions): Promise<{ size: number; contentType?: string } | null> {
    const s3Client = this.getS3Client(options?.region);
    const { bucket, key } = this.parsePath(path);

    try {
      const response = await s3Client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return { size: Number(response.ContentLength ?? 0), contentType: response.ContentType };
    } catch (error: any) {
      if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Delete a file from S3
   */
  async delete(path: string, options?: DeleteOptions): Promise<void> {
    const s3Client = this.getS3Client(options?.region);
    const { bucket, key } = this.parsePath(path);

    const command = new DeleteObjectCommand({ Bucket: bucket, Key: key });
    await s3Client.send(command);
    this.logger.debug(`File deleted from S3: ${bucket}/${key}`);
  }

  /**
   * Check if file exists in S3
   */
  async exists(path: string, options?: ExistsOptions): Promise<boolean> {
    const s3Client = this.getS3Client(options?.region);
    const { bucket, key } = this.parsePath(path);

    try {
      const command = new HeadObjectCommand({ Bucket: bucket, Key: key });
      await s3Client.send(command);
      return true;
    } catch (error: any) {
      if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Copy a file within S3 (same or different bucket)
   */
  async copy(sourcePath: string, destinationPath: string, options?: CopyOptions): Promise<void> {
    const s3Client = this.getS3Client(options?.region);

    if (options?.overwrite === false) {
      const destinationExists = await this.exists(destinationPath, { region: options?.region });
      if (destinationExists) {
        throw new Error(`Destination file already exists: ${destinationPath}`);
      }
    }

    const source = this.parsePath(sourcePath);
    const destination = this.parsePath(destinationPath);

    const command = new CopyObjectCommand({
      Bucket: destination.bucket,
      Key: destination.key,
      // Keys with spaces or special characters must be URL-encoded; "/" separators are kept.
      CopySource: `${source.bucket}/${encodeURIComponent(source.key).replace(/%2F/g, '/')}`,
      ContentType: options?.contentType,
    });

    await s3Client.send(command);
    this.logger.debug(`File copied in S3: ${source.bucket}/${source.key} -> ${destination.bucket}/${destination.key}`);
  }

  /**
   * Get a signed URL for the file
   */
  async getUrl(path: string, options?: UrlOptions): Promise<string> {
    const s3Client = this.getS3Client(options?.region);
    const { bucket, key } = this.parsePath(path);

    const command = new GetObjectCommand({ Bucket: bucket, Key: key });
    const expiresIn = options?.expiresIn || 3600; // Default 1 hour

    return options.expiresIn > 0? getSignedUrl(s3Client, command, { expiresIn }) : `https://${bucket}.s3.${options?.region || this.defaultRegion}.amazonaws.com/${key}`;
  }
}
