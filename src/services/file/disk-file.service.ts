import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { randomUUID } from 'crypto';
import { IFileService, WriteOptions, CopyOptions, UrlOptions } from './file-service.interface';
import { assertDiskMediaPath, toPublicMediaUrlPath } from './media-storage-paths';

export interface MediaFileIdentity {
  dev: bigint;
  ino: bigint;
  birthtimeNs: bigint;
}

export interface MediaWriteResult {
  url: string;
  size: number;
  identity: MediaFileIdentity;
}

/**
 * Disk-based implementation of IFileService.
 * Handles file operations on the local filesystem.
 * Callers are responsible for providing complete paths (use DiskStoragePathBuilder for primary storage paths).
 */
@Injectable()
export class DiskFileService implements IFileService {
  private readonly logger = new Logger(DiskFileService.name);
  private readonly baseUrl: string;

  constructor() {
    this.baseUrl = process.env.BASE_URL || '';
  }

  /**
   * Read file contents as Buffer
   */
  async read(filePath: string): Promise<Buffer> {
    return fsPromises.readFile(filePath);
  }

  /**
   * Read file contents as a stream
   */
  async readStream(filePath: string): Promise<Readable> {
    // Verify file exists before creating stream
    await fsPromises.access(filePath, fs.constants.F_OK);
    return fs.createReadStream(filePath);
  }

  /** Media I/O is confined separately: generic I/O also handles upload temp files. */
  openMediaFile(filePath: string): { fd: number; stat: fs.Stats } {
    // Do not yield between validation and open. O_NOFOLLOW protects the final
    // component; trusted directory ownership protects parent components.
    assertDiskMediaPath(filePath);
    const fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      this.assertRegularMediaFile(stat);
      return { fd, stat };
    } catch (error) {
      fs.closeSync(fd);
      throw error;
    }
  }

  async readMediaStream(filePath: string): Promise<Readable> {
    const { fd } = this.openMediaFile(filePath);
    try {
      return fs.createReadStream(filePath, { fd, autoClose: true });
    } catch (error) {
      fs.closeSync(fd);
      throw error;
    }
  }

  async statMedia(filePath: string): Promise<{ size: number; identity: MediaFileIdentity } | null> {
    try {
      const { fd, stat } = this.openMediaFile(filePath);
      try {
        const exact = fs.fstatSync(fd, { bigint: true });
        return { size: stat.size, identity: { dev: exact.dev, ino: exact.ino, birthtimeNs: exact.birthtimeNs } };
      } finally {
        fs.closeSync(fd);
      }
    } catch (error: any) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async writeMediaStream(filePath: string, stream: Readable): Promise<string> {
    return (await this.replaceMediaStreamWithMetadata(filePath, stream)).url;
  }

  /**
   * Write media to `filePath`, replacing a regular file that is already there. The bytes go to a
   * hidden temp file in the same folder through the exclusive write below, and the temp file is
   * renamed into place only once complete, so a failed write leaves the existing file intact.
   * A symlink, hard link or directory at the destination is refused, and so is a destination that
   * appears or changes while the bytes are being written.
   */
  async replaceMediaStreamWithMetadata(filePath: string, stream: Readable): Promise<MediaWriteResult> {
    let tempPath: string | undefined;
    let written: MediaWriteResult | undefined;
    try {
      assertDiskMediaPath(filePath);
      const existing = this.inspectMediaDestination(filePath);
      // Dot-prefixed, so the public media handler never serves a half-written file.
      tempPath = path.join(path.dirname(filePath), `.media-upload-${randomUUID()}.tmp`);
      written = await this.writeMediaStreamWithMetadata(tempPath, stream);
      // No yield from here to the rename.
      assertDiskMediaPath(filePath);
      if (!this.sameDestination(existing, this.inspectMediaDestination(filePath))) {
        throw new Error('Media destination changed during upload');
      }
      // rename replaces the destination entry itself and never follows it.
      fs.renameSync(tempPath, filePath);
      tempPath = undefined;
      this.assertRegularMediaFile(fs.lstatSync(filePath));
      if (!this.sameMediaFile(fs.lstatSync(filePath, { bigint: true }), written.identity)) {
        throw new Error('Media destination changed during upload');
      }
      return { url: this.buildUrl(filePath), size: written.size, identity: written.identity };
    } catch (error) {
      stream.destroy();
      if (tempPath && written) {
        try { this.removeMediaFile(tempPath, written.identity); } catch { /* Preserve the source error. */ }
      }
      throw error;
    }
  }

  /** Exclusive write: fails with EEXIST if `filePath` exists. Migration staging relies on this. */
  async writeMediaStreamWithMetadata(filePath: string, stream: Readable): Promise<MediaWriteResult> {
    let fd: number | undefined;
    let identity: MediaFileIdentity | undefined;
    let output: fs.WriteStream | undefined;
    try {
      assertDiskMediaPath(filePath);
      // These metadata operations deliberately do not yield. Byte transfer remains
      // asynchronous and uses only the opened descriptor, never a reopened path.
      fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
      assertDiskMediaPath(filePath);
      fd = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_CREAT |
        fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      const stat = fs.fstatSync(fd);
      const exactStat = fs.fstatSync(fd, { bigint: true });
      identity = { dev: exactStat.dev, ino: exactStat.ino, birthtimeNs: exactStat.birthtimeNs };
      this.assertRegularMediaFile(stat);
      output = fs.createWriteStream(filePath, {
        fd,
        // Retain the actual descriptor through failure cleanup, pinning the inode
        // so it cannot be recycled for a replacement before the identity check.
        fs: { write: fs.write, writev: fs.writev, close: (_fd, callback) => callback(null) },
      });
      await pipeline(stream, output);
      assertDiskMediaPath(filePath);
      this.assertRegularMediaFile(fs.lstatSync(filePath));
      if (!this.sameMediaFile(fs.lstatSync(filePath, { bigint: true }), identity)) {
        throw new Error('Media destination changed during upload');
      }
      return { url: this.buildUrl(filePath), size: output.bytesWritten, identity };
    } catch (error) {
      stream.destroy();
      // A failed request must never unlink another request's replacement file.
      if (identity) {
        try { this.removeMediaFile(filePath, identity); } catch { /* Preserve the source error. */ }
      }
      throw error;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  async copyToMedia(sourcePath: string, destinationPath: string): Promise<void> {
    assertDiskMediaPath(destinationPath);
    await this.writeMediaStream(destinationPath, await this.readStream(sourcePath));
  }

  async deleteMedia(filePath: string, expected?: MediaFileIdentity): Promise<void> {
    this.removeMediaFile(filePath, expected);
  }

  /** Atomically publish a completed migration file without replacing a concurrent upload. */
  publishMediaFile(tempPath: string, finalPath: string, expected: MediaFileIdentity, replace?: MediaFileIdentity): void {
    assertDiskMediaPath(tempPath);
    assertDiskMediaPath(finalPath);
    this.assertRegularMediaFile(fs.lstatSync(tempPath));
    const stat = fs.lstatSync(tempPath, { bigint: true });
    if (!this.sameMediaFile(stat, expected)) throw new Error('Media staging file changed');
    let backup: string | undefined;
    let removedOriginal = false;
    try {
      if (replace) {
        this.assertRegularMediaFile(fs.lstatSync(finalPath));
        if (!this.sameMediaFile(fs.lstatSync(finalPath, { bigint: true }), replace)) {
          throw Object.assign(new Error('Media target changed before publication'), { code: 'EEXIST' });
        }
        // Explicit migration overwrite: retain the original until publication
        // succeeds, and replace only the target inode the caller inspected.
        backup = `${finalPath}.replaced-${randomUUID()}`;
        fs.linkSync(finalPath, backup);
        fs.unlinkSync(finalPath);
        removedOriginal = true;
      }
      // link, unlike rename, fails with EEXIST rather than replacing another file.
      fs.linkSync(tempPath, finalPath);
    } catch (error) {
      if (backup) {
        try {
          if (removedOriginal) fs.linkSync(backup, finalPath);
          fs.unlinkSync(backup);
        } catch { /* Keep the original in its backup if another writer won the name. */ }
      }
      throw error;
    }
    fs.unlinkSync(tempPath);
    if (backup) fs.unlinkSync(backup);
  }

  private removeMediaFile(filePath: string, expected?: MediaFileIdentity): void {
    assertDiskMediaPath(filePath);
    this.assertRegularMediaFile(fs.lstatSync(filePath));
    const stat = fs.lstatSync(filePath, { bigint: true });
    if (expected && !this.sameMediaFile(stat, expected)) return;
    fs.unlinkSync(filePath);
  }

  /** Identity of the regular file at `filePath`, or null if there is none. Anything else is refused. */
  private inspectMediaDestination(filePath: string): MediaFileIdentity | null {
    let stat: fs.BigIntStats;
    try {
      stat = fs.lstatSync(filePath, { bigint: true });
    } catch (error: any) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    this.assertRegularMediaFile(fs.lstatSync(filePath));
    return { dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs };
  }

  private sameDestination(before: MediaFileIdentity | null, after: MediaFileIdentity | null): boolean {
    if (!before || !after) return before === after;
    return before.dev === after.dev && before.ino === after.ino && before.birthtimeNs === after.birthtimeNs;
  }

  private sameMediaFile(stat: fs.BigIntStats, expected: MediaFileIdentity): boolean {
    return stat.dev === expected.dev && stat.ino === expected.ino && stat.birthtimeNs === expected.birthtimeNs;
  }

  private assertRegularMediaFile(stat: fs.Stats): void {
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Media must be a regular file with a single link');
  }

  /**
   * Write data to a file
   * Automatically creates parent directories if they don't exist
   * @returns Public URL of the written file
   */
  async write(filePath: string, data: Buffer | string, options?: WriteOptions): Promise<string> {
    if (options?.confinedMedia) return this.writeMediaStream(filePath, Readable.from([data]));
    await this.ensureDirectoryExists(filePath);
    await fsPromises.writeFile(filePath, data);
    return this.buildUrl(filePath);
  }

  /**
   * Write a stream to a file
   * Automatically creates parent directories if they don't exist
   * @returns Public URL of the written file
   */
  async writeStream(filePath: string, stream: Readable, options?: WriteOptions): Promise<string> {
    await this.ensureDirectoryExists(filePath);
    const writeStream = fs.createWriteStream(filePath);
    await pipeline(stream, writeStream);
    this.logger.debug(`File saved via stream: ${filePath}`);
    return this.buildUrl(filePath);
  }

  /**
   * Delete a file
   */
  async delete(filePath: string): Promise<void> {
    await fsPromises.unlink(filePath);
  }

  /**
   * Check if file exists
   */
  async exists(filePath: string): Promise<boolean> {
    try {
      await fsPromises.access(filePath, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Get size of a file without reading it
   * @returns null if the file does not exist
   */
  async stat(filePath: string): Promise<{ size: number } | null> {
    try {
      const stats = await fsPromises.stat(filePath);
      return { size: stats.size };
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  /**
   * Copy a file from source to destination
   * Automatically creates parent directories if they don't exist
   */
  async copy(sourcePath: string, destinationPath: string, options?: CopyOptions): Promise<void> {
    if (options?.overwrite === false) {
      const destinationExists = await this.exists(destinationPath);
      if (destinationExists) {
        throw new Error(`Destination file already exists: ${destinationPath}`);
      }
    }

    await this.ensureDirectoryExists(destinationPath);
    const data = await this.read(sourcePath);
    await this.write(destinationPath, data, { contentType: options?.contentType });
  }

  /**
   * Get an accessible URL for the file
   */
  async getUrl(filePath: string, options?: UrlOptions): Promise<string> {
    return this.buildUrl(filePath);
  }

  /**
   * Ensures the parent directory exists for the given file path
   */
  private async ensureDirectoryExists(filePath: string): Promise<void> {
    const dir = path.dirname(filePath);
    try {
      await fsPromises.access(dir, fs.constants.F_OK);
    } catch {
      await fsPromises.mkdir(dir, { recursive: true });
    }
  }

  private buildUrl(filePath: string): string {
    const normalizedBaseUrl = this.baseUrl.replace(/\/+$/, '');
    const publicUrlPath = toPublicMediaUrlPath(filePath);
    if (!publicUrlPath && path.isAbsolute(filePath)) {
      this.logger.warn(`Building a URL for a disk path outside the public media folder: ${filePath}`);
    }
    const normalizedPath = (publicUrlPath ?? filePath).replace(/^\/+/, '');

    if (!normalizedBaseUrl) {
      return `/${normalizedPath}`;
    }

    return `${normalizedBaseUrl}/${normalizedPath}`;
  }
}
