import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  BlobServiceClient,
  BlobClient,
  BlobSASPermissions,
  StorageSharedKeyCredential,
  UserDelegationKey,
  generateBlobSASQueryParameters,
} from '@azure/storage-blob';
import { DefaultAzureCredential } from '@azure/identity';
import { Readable } from 'stream';
import { ERROR_MESSAGES } from 'src/constants/error-messages';
import { IFileService, WriteOptions, CopyOptions, UrlOptions, ReadOptions, DeleteOptions, ExistsOptions } from './file-service.interface';
import { chooseMultipartPartSize } from './multipart-part-size';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const MAX_DELEGATION_KEY_MS = 7 * 24 * HOUR_MS;

/**
 * Azure Blob Storage implementation of IFileService.
 * Handles file operations on Azure Blob Storage.
 *
 * Configuration via environment variables, in this order of precedence:
 * - AZURE_STORAGE_CONNECTION_STRING: full connection string (also used for Azurite)
 * - AZURE_STORAGE_ACCOUNT_NAME + AZURE_STORAGE_ACCOUNT_KEY: shared key
 * - AZURE_STORAGE_ACCOUNT_NAME alone: DefaultAzureCredential (managed identity, Azure CLI,
 *   or AZURE_CLIENT_ID / AZURE_TENANT_ID / AZURE_CLIENT_SECRET)
 * - AZURE_STORAGE_ENDPOINT: Optional blob endpoint override (Azurite, sovereign clouds)
 * - AZURE_STORAGE_DEFAULT_CONTAINER: Default container used when path has no "container:" prefix
 *
 * The client is built on first use, so an unconfigured app still starts.
 * Region does not apply to Azure: storage is addressed by account.
 *
 * Path format: "container:blobName" or just "blobName" (falls back to AZURE_STORAGE_DEFAULT_CONTAINER)
 */
@Injectable()
export class AzureBlobFileService implements IFileService, OnModuleInit {
  private readonly logger = new Logger(AzureBlobFileService.name);
  private client: BlobServiceClient | null = null;
  private connectionString: string | null = null;
  private configuredAccountName: string | null = null;
  private accountKey: string | null = null;
  private endpoint: string | null = null;
  private defaultContainer: string | null = null;
  private delegationKey: UserDelegationKey | null = null;

  onModuleInit() {
    this.connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING || null;
    this.configuredAccountName = process.env.AZURE_STORAGE_ACCOUNT_NAME || null;
    this.accountKey = process.env.AZURE_STORAGE_ACCOUNT_KEY || null;
    this.endpoint = process.env.AZURE_STORAGE_ENDPOINT || null;
    this.defaultContainer = process.env.AZURE_STORAGE_DEFAULT_CONTAINER || null;

    if (this.accountKey && !this.configuredAccountName) {
      this.logger.warn('AZURE_STORAGE_ACCOUNT_KEY is set without AZURE_STORAGE_ACCOUNT_NAME and is ignored.');
    }

    if (this.connectionString) {
      this.logger.log('AzureBlobFileService configured with a connection string');
    } else if (this.configuredAccountName) {
      this.logger.log(`AzureBlobFileService configured for account "${this.configuredAccountName}" using ${this.accountKey ? 'the account key' : 'DefaultAzureCredential'}`);
    } else {
      this.logger.log('AzureBlobFileService is not configured (Azure Blob Storage is unused until Azure env vars are set)');
    }
  }

  private getClient(): BlobServiceClient {
    if (this.client) {
      return this.client;
    }
    if (this.connectionString) {
      this.client = BlobServiceClient.fromConnectionString(this.connectionString);
    } else if (this.configuredAccountName) {
      const url = this.endpoint || `https://${this.configuredAccountName}.blob.core.windows.net`;
      this.client = new BlobServiceClient(
        url,
        this.accountKey ? new StorageSharedKeyCredential(this.configuredAccountName, this.accountKey) : new DefaultAzureCredential(),
      );
    } else {
      throw new Error(ERROR_MESSAGES.AZURE_STORAGE_NOT_CONFIGURED);
    }
    return this.client;
  }

  /** Storage account name, used in error messages. */
  accountName(): string {
    return this.getClient().accountName;
  }

  /**
   * Parse path to extract container and blob name.
   * Format: "container:blobName" or just "blobName" (falls back to AZURE_STORAGE_DEFAULT_CONTAINER)
   *
   * @throws Error if no container can be resolved
   */
  private parsePath(path: string): { container: string; blobName: string } {
    const colonIndex = path.indexOf(':');
    if (colonIndex > 0 && colonIndex < path.length - 1) {
      return {
        container: path.substring(0, colonIndex),
        blobName: path.substring(colonIndex + 1),
      };
    }
    if (this.defaultContainer) {
      return { container: this.defaultContainer, blobName: path };
    }
    throw new Error(`Invalid Azure path format: "${path}". Expected format: "container:blobName" or set AZURE_STORAGE_DEFAULT_CONTAINER environment variable.`);
  }

  private blobOf(path: string): { blob: BlobClient; container: string; blobName: string } {
    const { container, blobName } = this.parsePath(path);
    const blob = this.getClient().getContainerClient(container).getBlobClient(blobName);
    return { blob, container, blobName };
  }

  async read(path: string, _options?: ReadOptions): Promise<Buffer> {
    const { blob } = this.blobOf(path);
    return blob.downloadToBuffer();
  }

  async readStream(path: string, _options?: ReadOptions): Promise<Readable> {
    const { blob } = this.blobOf(path);
    const response = await blob.download();
    if (!response.readableStreamBody) {
      throw new Error(`Azure returned no content stream for "${path}"`);
    }
    return response.readableStreamBody as Readable;
  }

  /**
   * Write data to Azure Blob Storage
   * @returns Plain URL of the uploaded blob
   */
  async write(path: string, data: Buffer | string, options?: WriteOptions): Promise<string> {
    const { blob, container, blobName } = this.blobOf(path);
    await blob.getBlockBlobClient().uploadData(typeof data === 'string' ? Buffer.from(data) : data, {
      blobHTTPHeaders: { blobContentType: options?.contentType },
    });
    this.logger.debug(`File uploaded to Azure: ${container}/${blobName}`);
    return blob.url;
  }

  /**
   * Write a stream to Azure Blob Storage
   * Blocks are staged and committed only at the end, so a failure never leaves a partial blob under the final name.
   * @returns Plain URL of the uploaded blob
   */
  async writeStream(path: string, stream: Readable, options?: WriteOptions): Promise<string> {
    const { blob, container, blobName } = this.blobOf(path);
    await blob.getBlockBlobClient().uploadStream(stream, chooseMultipartPartSize(options?.contentLength), 4, {
      blobHTTPHeaders: { blobContentType: options?.contentType },
    });
    this.logger.debug(`File uploaded to Azure via stream: ${container}/${blobName}`);
    return blob.url;
  }

  /**
   * Whether the container exists and can be reached with the current credentials.
   * A permission problem is thrown, not reported as "missing".
   */
  async containerExists(container: string): Promise<boolean> {
    try {
      return await this.getClient().getContainerClient(container).exists();
    } catch (error: any) {
      if (error?.statusCode === 404) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Get size and content type of a blob without downloading it.
   * @returns null if the blob does not exist
   */
  async stat(path: string, _options?: ExistsOptions): Promise<{ size: number; contentType?: string } | null> {
    const { blob } = this.blobOf(path);
    try {
      const props = await blob.getProperties();
      return { size: Number(props.contentLength ?? 0), contentType: props.contentType };
    } catch (error: any) {
      if (error?.statusCode === 404) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Delete a blob. Deleting a missing blob succeeds, as on S3.
   */
  async delete(path: string, _options?: DeleteOptions): Promise<void> {
    const { blob, container, blobName } = this.blobOf(path);
    await blob.deleteIfExists();
    this.logger.debug(`File deleted from Azure: ${container}/${blobName}`);
  }

  async exists(path: string, _options?: ExistsOptions): Promise<boolean> {
    const { blob } = this.blobOf(path);
    return blob.exists();
  }

  /**
   * Copy a blob within the storage account (same or different container)
   */
  async copy(sourcePath: string, destinationPath: string, options?: CopyOptions): Promise<void> {
    if (options?.overwrite === false && (await this.exists(destinationPath))) {
      throw new Error(`Destination file already exists: ${destinationPath}`);
    }

    const source = this.blobOf(sourcePath);
    const destination = this.blobOf(destinationPath);

    const poller = await destination.blob.beginCopyFromURL(source.blob.url);
    await poller.pollUntilDone();
    if (options?.contentType) {
      await destination.blob.setHTTPHeaders({ blobContentType: options.contentType });
    }
    this.logger.debug(`File copied in Azure: ${source.container}/${source.blobName} -> ${destination.container}/${destination.blobName}`);
  }

  /**
   * Get a URL for the blob: a read-only SAS URL when expiresIn (seconds) > 0, otherwise the plain blob URL.
   */
  async getUrl(path: string, options?: UrlOptions): Promise<string> {
    const { blob, container, blobName } = this.blobOf(path);
    const expiresIn = options?.expiresIn ?? 0;
    return expiresIn > 0 ? this.signedReadUrl(blob, container, blobName, expiresIn) : blob.url;
  }

  private async signedReadUrl(blob: BlobClient, containerName: string, blobName: string, expiresInSeconds: number): Promise<string> {
    const now = Date.now();
    // Start slightly in the past so clock skew between app and storage does not reject a fresh URL.
    const startsOn = new Date(now - 5 * MINUTE_MS);
    let expiresOn = new Date(now + expiresInSeconds * 1000);
    const permissions = BlobSASPermissions.parse('r');

    if (blob.credential instanceof StorageSharedKeyCredential) {
      return blob.generateSasUrl({ permissions, startsOn, expiresOn });
    }

    const key = await this.getDelegationKey(expiresOn);
    // A user-delegation SAS cannot outlive its key.
    if (key.signedExpiresOn < expiresOn) {
      expiresOn = key.signedExpiresOn;
    }
    const sas = generateBlobSASQueryParameters(
      { containerName, blobName, permissions, startsOn, expiresOn },
      key,
      this.getClient().accountName,
    ).toString();
    return `${blob.url}?${sas}`;
  }

  // Reused until it is within 5 minutes of expiry, so each URL does not cost a service call.
  private async getDelegationKey(sasExpiresOn: Date): Promise<UserDelegationKey> {
    const now = Date.now();
    if (this.delegationKey && this.delegationKey.signedExpiresOn.getTime() - 5 * MINUTE_MS > now) {
      return this.delegationKey;
    }
    const keyExpiry = Math.min(Math.max(sasExpiresOn.getTime(), now + HOUR_MS), now + MAX_DELEGATION_KEY_MS);
    this.delegationKey = await this.getClient().getUserDelegationKey(new Date(now - 5 * MINUTE_MS), new Date(keyExpiry));
    return this.delegationKey;
  }
}
