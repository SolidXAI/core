import { Readable } from 'stream';

// Partial mock: keep the real StorageSharedKeyCredential and BlobSASPermissions so the
// `instanceof` branch that picks the SAS path is exercised for real.
const mockFromConnectionString = jest.fn();
const mockBlobServiceClient = jest.fn();
const mockGenerateSas = jest.fn();
jest.mock('@azure/storage-blob', () => {
  const actual = jest.requireActual('@azure/storage-blob');
  return {
    ...actual,
    BlobServiceClient: Object.assign(
      jest.fn().mockImplementation((...args: any[]) => mockBlobServiceClient(...args)),
      { fromConnectionString: (...args: any[]) => mockFromConnectionString(...args) },
    ),
    generateBlobSASQueryParameters: (...args: any[]) => mockGenerateSas(...args),
  };
});

const mockDefaultCredential = jest.fn();
jest.mock('@azure/identity', () => ({
  DefaultAzureCredential: jest.fn().mockImplementation(() => {
    mockDefaultCredential();
    return { kind: 'default-azure-credential' };
  }),
}));

import { StorageSharedKeyCredential } from '@azure/storage-blob';
import { ERROR_MESSAGES } from 'src/constants/error-messages';
import { AzureBlobFileService } from './azure-blob-file.service';

const AZURE_ENV = [
  'AZURE_STORAGE_CONNECTION_STRING', 'AZURE_STORAGE_ACCOUNT_NAME', 'AZURE_STORAGE_ACCOUNT_KEY',
  'AZURE_STORAGE_ENDPOINT', 'AZURE_STORAGE_DEFAULT_CONTAINER',
];

const sharedKey = () => new StorageSharedKeyCredential('acct', Buffer.from('secret').toString('base64'));

describe('AzureBlobFileService', () => {
  let originalEnv: NodeJS.ProcessEnv;
  let service: AzureBlobFileService;
  let blob: any;
  let containerClient: any;
  let client: any;

  beforeEach(() => {
    originalEnv = process.env;
    process.env = { ...originalEnv };
    for (const key of AZURE_ENV) delete process.env[key];
    jest.clearAllMocks();

    blob = {
      url: 'https://acct.blob.core.windows.net/media/dir/file.txt',
      credential: sharedKey(),
      exists: jest.fn().mockResolvedValue(true),
      getProperties: jest.fn(),
      generateSasUrl: jest.fn().mockResolvedValue('https://acct.blob.core.windows.net/media/dir/file.txt?sig=shared'),
      deleteIfExists: jest.fn().mockResolvedValue({ succeeded: true }),
      download: jest.fn(),
      downloadToBuffer: jest.fn(),
      beginCopyFromURL: jest.fn(),
      setHTTPHeaders: jest.fn().mockResolvedValue({}),
      getBlockBlobClient: jest.fn(),
    };
    containerClient = { getBlobClient: jest.fn().mockReturnValue(blob), exists: jest.fn() };
    client = {
      accountName: 'acct',
      getContainerClient: jest.fn().mockReturnValue(containerClient),
      getUserDelegationKey: jest.fn(),
    };
    mockFromConnectionString.mockReturnValue(client);
    mockBlobServiceClient.mockReturnValue(client);

    service = new AzureBlobFileService();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('credential order', () => {
    it('uses the connection string over everything else', async () => {
      process.env.AZURE_STORAGE_CONNECTION_STRING = 'UseDevelopmentStorage=true';
      process.env.AZURE_STORAGE_ACCOUNT_NAME = 'acct';
      process.env.AZURE_STORAGE_ACCOUNT_KEY = 'a2V5';
      service.onModuleInit();

      await service.exists('media:a.txt');

      expect(mockFromConnectionString).toHaveBeenCalledWith('UseDevelopmentStorage=true');
      expect(mockBlobServiceClient).not.toHaveBeenCalled();
    });

    it('prefers the account key over the Azure identity', async () => {
      process.env.AZURE_STORAGE_ACCOUNT_NAME = 'acct';
      process.env.AZURE_STORAGE_ACCOUNT_KEY = Buffer.from('secret').toString('base64');
      service.onModuleInit();

      await service.exists('media:a.txt');

      const [url, credential] = mockBlobServiceClient.mock.calls[0];
      expect(url).toBe('https://acct.blob.core.windows.net');
      expect(credential).toBeInstanceOf(StorageSharedKeyCredential);
      expect(mockDefaultCredential).not.toHaveBeenCalled();
    });

    it('falls back to DefaultAzureCredential with only an account name, honouring the endpoint override', async () => {
      process.env.AZURE_STORAGE_ACCOUNT_NAME = 'acct';
      process.env.AZURE_STORAGE_ENDPOINT = 'http://127.0.0.1:10000/acct';
      service.onModuleInit();

      await service.exists('media:a.txt');

      const [url, credential] = mockBlobServiceClient.mock.calls[0];
      expect(url).toBe('http://127.0.0.1:10000/acct');
      expect(credential).toEqual({ kind: 'default-azure-credential' });
    });

    it('does not throw on init when unconfigured, only on first use', async () => {
      expect(() => service.onModuleInit()).not.toThrow();
      await expect(service.exists('media:a.txt')).rejects.toThrow(ERROR_MESSAGES.AZURE_STORAGE_NOT_CONFIGURED);
    });

    it('builds the client once and reuses it', async () => {
      process.env.AZURE_STORAGE_CONNECTION_STRING = 'UseDevelopmentStorage=true';
      service.onModuleInit();

      await service.exists('media:a.txt');
      await service.exists('media:b.txt');

      expect(mockFromConnectionString).toHaveBeenCalledTimes(1);
    });
  });

  describe('parsePath', () => {
    beforeEach(() => {
      process.env.AZURE_STORAGE_CONNECTION_STRING = 'UseDevelopmentStorage=true';
    });

    it('splits "container:blob" on the first colon', async () => {
      service.onModuleInit();
      await service.exists('media:dir/a:b.txt');
      expect(client.getContainerClient).toHaveBeenCalledWith('media');
      expect(containerClient.getBlobClient).toHaveBeenCalledWith('dir/a:b.txt');
    });

    it('uses the default container when the path has no prefix', async () => {
      process.env.AZURE_STORAGE_DEFAULT_CONTAINER = 'fallback';
      service.onModuleInit();
      await service.exists('dir/a.txt');
      expect(client.getContainerClient).toHaveBeenCalledWith('fallback');
      expect(containerClient.getBlobClient).toHaveBeenCalledWith('dir/a.txt');
    });

    it('throws a container error when there is no prefix and no default', async () => {
      service.onModuleInit();
      await expect(service.exists('a.txt')).rejects.toThrow(/Expected format: "container:blobName"/);
    });
  });

  describe('getUrl', () => {
    beforeEach(() => {
      process.env.AZURE_STORAGE_CONNECTION_STRING = 'UseDevelopmentStorage=true';
      service.onModuleInit();
    });

    it('returns the plain blob URL for expiresIn 0 or no options', async () => {
      await expect(service.getUrl('media:dir/file.txt', { expiresIn: 0 })).resolves.toBe(blob.url);
      await expect(service.getUrl('media:dir/file.txt')).resolves.toBe(blob.url);
      expect(blob.generateSasUrl).not.toHaveBeenCalled();
    });

    it('signs with the shared key when the client has one', async () => {
      const url = await service.getUrl('media:dir/file.txt', { expiresIn: 60 });

      expect(url).toContain('sig=shared');
      const args = blob.generateSasUrl.mock.calls[0][0];
      expect(args.permissions.read).toBe(true);
      expect(args.permissions.write).toBe(false);
      expect(args.expiresOn.getTime() - Date.now()).toBeGreaterThan(55_000);
      expect(args.startsOn.getTime()).toBeLessThan(Date.now());
      expect(client.getUserDelegationKey).not.toHaveBeenCalled();
    });

    it('uses a user delegation key without a shared key, and reuses the key across calls', async () => {
      blob.credential = { kind: 'token-credential' };
      const key = { signedExpiresOn: new Date(Date.now() + 2 * 3600 * 1000) };
      client.getUserDelegationKey.mockResolvedValue(key);
      mockGenerateSas.mockReturnValue({ toString: () => 'sig=delegation' });

      const first = await service.getUrl('media:dir/file.txt', { expiresIn: 60 });
      const second = await service.getUrl('media:dir/file.txt', { expiresIn: 120 });

      expect(first).toBe(`${blob.url}?sig=delegation`);
      expect(second).toBe(`${blob.url}?sig=delegation`);
      expect(client.getUserDelegationKey).toHaveBeenCalledTimes(1);
      const [sasValues, usedKey, account] = mockGenerateSas.mock.calls[0];
      expect(sasValues).toMatchObject({ containerName: 'media', blobName: 'dir/file.txt' });
      expect(usedKey).toBe(key);
      expect(account).toBe('acct');
    });

    it('requests a new delegation key once the cached one is close to expiry', async () => {
      blob.credential = { kind: 'token-credential' };
      client.getUserDelegationKey
        .mockResolvedValueOnce({ signedExpiresOn: new Date(Date.now() + 2 * 60 * 1000) })
        .mockResolvedValueOnce({ signedExpiresOn: new Date(Date.now() + 3600 * 1000) });
      mockGenerateSas.mockReturnValue({ toString: () => 'sig=d' });

      await service.getUrl('media:dir/file.txt', { expiresIn: 60 });
      await service.getUrl('media:dir/file.txt', { expiresIn: 60 });

      expect(client.getUserDelegationKey).toHaveBeenCalledTimes(2);
    });

    it('never lets the SAS outlive its delegation key', async () => {
      blob.credential = { kind: 'token-credential' };
      const keyExpiry = new Date(Date.now() + 30 * 60 * 1000);
      client.getUserDelegationKey.mockResolvedValue({ signedExpiresOn: keyExpiry });
      mockGenerateSas.mockReturnValue({ toString: () => 'sig=d' });

      await service.getUrl('media:dir/file.txt', { expiresIn: 3 * 3600 });

      expect(mockGenerateSas.mock.calls[0][0].expiresOn.getTime()).toBe(keyExpiry.getTime());
    });
  });

  describe('stat / containerExists', () => {
    beforeEach(() => {
      process.env.AZURE_STORAGE_CONNECTION_STRING = 'UseDevelopmentStorage=true';
      service.onModuleInit();
    });

    it('stat returns size and content type', async () => {
      blob.getProperties.mockResolvedValue({ contentLength: 12, contentType: 'text/plain' });
      await expect(service.stat('media:dir/file.txt')).resolves.toEqual({ size: 12, contentType: 'text/plain' });
    });

    it('stat returns null on 404 and rethrows 403', async () => {
      blob.getProperties.mockRejectedValueOnce({ statusCode: 404 });
      await expect(service.stat('media:dir/file.txt')).resolves.toBeNull();

      const denied = { statusCode: 403, code: 'AuthorizationFailure' };
      blob.getProperties.mockRejectedValueOnce(denied);
      await expect(service.stat('media:dir/file.txt')).rejects.toBe(denied);
    });

    it('containerExists returns false on 404 and throws on 403', async () => {
      containerClient.exists.mockResolvedValueOnce(true);
      await expect(service.containerExists('media')).resolves.toBe(true);

      containerClient.exists.mockRejectedValueOnce({ statusCode: 404 });
      await expect(service.containerExists('media')).resolves.toBe(false);

      const denied = { statusCode: 403 };
      containerClient.exists.mockRejectedValueOnce(denied);
      await expect(service.containerExists('media')).rejects.toBe(denied);
    });
  });

  describe('write / delete / copy', () => {
    let blockBlob: any;

    beforeEach(() => {
      process.env.AZURE_STORAGE_CONNECTION_STRING = 'UseDevelopmentStorage=true';
      service.onModuleInit();
      blockBlob = { uploadData: jest.fn().mockResolvedValue({}), uploadStream: jest.fn().mockResolvedValue({}) };
      blob.getBlockBlobClient.mockReturnValue(blockBlob);
    });

    it('write uploads with the content type and returns the blob URL', async () => {
      const url = await service.write('media:dir/file.txt', 'hi', { contentType: 'text/plain' });
      expect(url).toBe(blob.url);
      expect(blockBlob.uploadData).toHaveBeenCalledWith(Buffer.from('hi'), { blobHTTPHeaders: { blobContentType: 'text/plain' } });
    });

    it('writeStream uploads with 4 buffers and the chosen block size', async () => {
      const stream = Readable.from(['x']);
      const url = await service.writeStream('media:dir/file.txt', stream, { contentType: 'image/png', contentLength: 100 });
      expect(url).toBe(blob.url);
      expect(blockBlob.uploadStream).toHaveBeenCalledWith(stream, 8 * 1024 * 1024, 4, { blobHTTPHeaders: { blobContentType: 'image/png' } });
    });

    it('delete tolerates a missing blob', async () => {
      await expect(service.delete('media:dir/file.txt')).resolves.toBeUndefined();
      expect(blob.deleteIfExists).toHaveBeenCalled();
    });

    it('readStream throws when Azure returns no body', async () => {
      blob.download.mockResolvedValue({});
      await expect(service.readStream('media:dir/file.txt')).rejects.toThrow(/no content stream/);
    });

    it('copy refuses to overwrite when overwrite is false', async () => {
      await expect(service.copy('media:a.txt', 'media:b.txt', { overwrite: false })).rejects.toThrow('Destination file already exists: media:b.txt');
      expect(blob.beginCopyFromURL).not.toHaveBeenCalled();
    });

    it('copy waits for the copy and then sets the content type', async () => {
      const pollUntilDone = jest.fn().mockResolvedValue({});
      blob.beginCopyFromURL.mockResolvedValue({ pollUntilDone });
      await service.copy('media:a.txt', 'media:b.txt', { contentType: 'text/plain' });
      expect(blob.beginCopyFromURL).toHaveBeenCalledWith(blob.url);
      expect(pollUntilDone).toHaveBeenCalled();
      expect(blob.setHTTPHeaders).toHaveBeenCalledWith({ blobContentType: 'text/plain' });
    });
  });
});
