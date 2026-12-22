import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import express from 'express';
import request from 'supertest';
import { DiskFileService } from './disk-file.service';
import { getPrivateMediaStorageDir, getPublicMediaStorageDir, resolveDiskMediaPath } from './media-storage-paths';
import { FileStorageProvider } from '../mediaStorageProviders/file-storage-provider';
import { MediaService } from '../media.service';
import { MediaFileStorageService } from '../media-file-storage.service';
import { publicMediaMiddleware } from './public-media.middleware';
import { MediaTransferService } from '../media-migration/media-transfer.service';

describe('filesystem media confinement (real filesystem)', () => {
  let sandbox: string;
  let outside: string;
  let disk: DiskFileService;
  let provider: FileStorageProvider<any>;
  let repo: any;
  let field: any;
  let mediaService: MediaService;
  const originalRoot = process.env.AB_MEDIA_FILE_STORAGE_ROOT;
  const originalDir = process.env.AB_MEDIA_FILE_STORAGE_DIR;

  beforeEach(async () => {
    sandbox = await fs.mkdtemp(path.join(os.tmpdir(), 'solid-media-security-'));
    process.env.AB_MEDIA_FILE_STORAGE_ROOT = sandbox;
    process.env.AB_MEDIA_FILE_STORAGE_DIR = 'media';
    outside = path.join(sandbox, 'outside');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'sentinel.txt'), 'unchanged');
    await fs.mkdir(getPublicMediaStorageDir());
    await fs.mkdir(getPrivateMediaStorageDir());
    disk = new DiskFileService();
    repo = { createMedia: jest.fn(async input => ({ id: 1, ...input })) };
    provider = new FileStorageProvider(disk, repo, {} as any, {} as any, {} as any);
    field = { id: 2, model: { id: 3 }, mediaStorageProvider: { id: 4, type: 'filesystem', isPublic: true } };
    // Exercise the actual download implementation without unrelated database dependencies.
    mediaService = Object.assign(Object.create(MediaService.prototype), {
      diskFileService: disk,
      moduleRef: { get: () => ({}) },
      repo: { findOne: jest.fn(async () => ({ id: 1, relativeUri: key, mediaStorageProviderMetadata: field.mediaStorageProvider })) },
    });
  });

  let key: string;
  afterEach(async () => {
    await fs.rm(sandbox, { recursive: true, force: true });
    if (originalRoot === undefined) delete process.env.AB_MEDIA_FILE_STORAGE_ROOT;
    else process.env.AB_MEDIA_FILE_STORAGE_ROOT = originalRoot;
    if (originalDir === undefined) delete process.env.AB_MEDIA_FILE_STORAGE_DIR;
    else process.env.AB_MEDIA_FILE_STORAGE_DIR = originalDir;
  });

  const bytes = () => Readable.from(['uploaded bytes']);
  const read = async (stream: Readable) => {
    const chunks = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString();
  };

  async function expectBlocked(candidate: string) {
    key = candidate;
    await expect(provider.storeStreams([[bytes(), key]], { id: 1 }, field)).rejects.toThrow();
    await expect(mediaService.fileDownloadStream({ id: 1 } as any)).rejects.toThrow();
    const deletion = provider.deleteByMediaRecord({ relativeUri: key, mediaStorageProviderMetadata: field.mediaStorageProvider } as any);
    if (key) await expect(deletion).rejects.toThrow();
    else await expect(deletion).resolves.toBeUndefined(); // No file associated with the row.
    expect(repo.createMedia).not.toHaveBeenCalled();
    expect(await fs.readFile(path.join(outside, 'sentinel.txt'), 'utf8')).toBe('unchanged');
  }

  it.each([
    '../outside/sentinel.txt', 'nested/../../outside/sentinel.txt',
    'media/../outside/sentinel.txt', '..\\outside\\sentinel.txt',
    'C:\\outside\\sentinel.txt', 'C:/outside/sentinel.txt', 'C:sentinel.txt',
    '\\\\server\\share\\sentinel.txt', '', '.', 'nested/./file.txt', 'file.txt\0.png',
  ])('blocks traversal/invalid keys for writes, reads and deletes: %s', async candidate => {
    await expectBlocked(candidate);
  });

  it('rejects absolute paths, including absolute paths inside the media folder', async () => {
    await expectBlocked(path.join(outside, 'sentinel.txt'));
    await expectBlocked(path.join(getPublicMediaStorageDir(), 'file.txt'));
  });

  it.each(['leaf', 'directory', 'dangling'])('rejects a %s symlink for writes, reads and deletes', async kind => {
    const target = kind === 'directory' ? outside : path.join(outside, kind === 'dangling' ? 'missing.txt' : 'sentinel.txt');
    await fs.symlink(target, path.join(getPublicMediaStorageDir(), 'link'));
    await expectBlocked(kind === 'directory' ? 'link/sentinel.txt' : 'link');
    expect((await fs.lstat(path.join(getPublicMediaStorageDir(), 'link'))).isSymbolicLink()).toBe(true);
    await expect(fs.stat(path.join(outside, 'missing.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a symlink replacing the media directory', async () => {
    await fs.rmdir(getPublicMediaStorageDir());
    await fs.symlink(outside, getPublicMediaStorageDir());
    await expectBlocked('sentinel.txt');
  });

  it('does not let a legacy prefix switch provider visibility', async () => {
    await expectBlocked('media-private/sentinel.txt');
    field.mediaStorageProvider.isPublic = false;
    await expectBlocked('media/sentinel.txt');
  });

  it.each([true, false])('supports valid nested/legacy keys on a provider with isPublic=%s', async isPublic => {
    field.mediaStorageProvider.isPublic = isPublic;
    key = `${isPublic ? 'media' : 'media-private'}/nested/document.txt`;
    await provider.storeStreams([[bytes(), key]], { id: 1 }, field);
    const downloaded = await mediaService.fileDownloadStream({ id: 1 } as any);
    expect(await read(downloaded.stream)).toBe('uploaded bytes');
    await provider.deleteByMediaRecord({ relativeUri: key, mediaStorageProviderMetadata: field.mediaStorageProvider } as any);
    await expect(fs.stat(resolveDiskMediaPath(key, isPublic))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['../../outside/sentinel.txt', '..\\outside\\sentinel.txt', '%2e%2e%2foutside%2fsentinel.txt', '/outside/sentinel.txt'])(
    'contains a multipart upload with original name %s', async originalname => {
      const temp = path.join(sandbox, 'upload-temp');
      await fs.writeFile(temp, 'multipart bytes');
      const [record] = await provider.store([{ path: temp, filename: 'random-id', originalname, mimetype: 'text/plain', size: 15 } as any], { id: 1 }, field);
      expect(record.relativeUri).toBe('random-id-sentinel.txt');
      expect(await fs.readFile(resolveDiskMediaPath(record.relativeUri), 'utf8')).toBe('multipart bytes');
      expect(await fs.readFile(path.join(outside, 'sentinel.txt'), 'utf8')).toBe('unchanged');
      await expect(fs.stat(temp)).rejects.toMatchObject({ code: 'ENOENT' });
    },
  );

  it('rejects a path injected through a custom upload filename', async () => {
    const temp = path.join(sandbox, 'upload-temp');
    await fs.writeFile(temp, 'bytes');
    await expect(provider.store([{ path: temp, filename: '../outside/sentinel', originalname: 'txt' } as any], { id: 1 }, field)).rejects.toThrow();
    expect(await fs.readdir(outside)).toEqual(['sentinel.txt']);
  });

  it('rejects a multipart destination symlink and leaves its target unchanged', async () => {
    const temp = path.join(sandbox, 'upload-temp');
    await fs.writeFile(temp, 'bytes');
    await fs.symlink(path.join(outside, 'sentinel.txt'), path.join(getPublicMediaStorageDir(), 'random-id-safe.txt'));
    await expect(provider.store([{ path: temp, filename: 'random-id', originalname: 'safe.txt' } as any], { id: 1 }, field)).rejects.toThrow();
    expect(await fs.readFile(path.join(outside, 'sentinel.txt'), 'utf8')).toBe('unchanged');
  });

  it('does not truncate existing files or hard-linked outside files', async () => {
    await fs.link(path.join(outside, 'sentinel.txt'), path.join(getPublicMediaStorageDir(), 'existing.txt'));
    await expect(provider.storeStreams([[bytes(), 'existing.txt']], { id: 1 }, field)).rejects.toThrow('single link');
    expect(await fs.readFile(path.join(outside, 'sentinel.txt'), 'utf8')).toBe('unchanged');
    expect(await fs.readdir(getPublicMediaStorageDir())).toEqual(['existing.txt']);
  });

  it('replaces an existing regular file with the same name and leaves no temp files', async () => {
    await provider.storeStreams([[Readable.from(['first bytes']), 'same.txt']], { id: 1 }, field);
    await provider.storeStreams([[Readable.from(['second bytes']), 'same.txt']], { id: 1 }, field);
    expect(await fs.readFile(resolveDiskMediaPath('same.txt'), 'utf8')).toBe('second bytes');
    expect(await fs.readdir(getPublicMediaStorageDir())).toEqual(['same.txt']);
    expect(repo.createMedia).toHaveBeenCalledTimes(2);
    expect(repo.createMedia.mock.calls[1][0].fileSize).toBe(12);
  });

  it('a failed replacement leaves the existing file intact and keeps the source error', async () => {
    await fs.writeFile(resolveDiskMediaPath('kept.txt'), 'original bytes');
    const stream = Readable.from((async function* () { yield 'partial'; throw new Error('source failed'); })());
    await expect(provider.storeStreams([[stream, 'kept.txt']], { id: 1 }, field)).rejects.toThrow('source failed');
    expect(await fs.readFile(resolveDiskMediaPath('kept.txt'), 'utf8')).toBe('original bytes');
    expect(await fs.readdir(getPublicMediaStorageDir())).toEqual(['kept.txt']);
  });

  it('removes partial files after a stream fails', async () => {
    const stream = Readable.from((async function* () { yield 'partial'; throw new Error('source failed'); })());
    await expect(provider.storeStreams([[stream, 'partial.txt']], { id: 1 }, field)).rejects.toThrow('source failed');
    expect(await fs.readdir(getPublicMediaStorageDir())).toEqual([]);
  });

  it('shared deletion refuses an outside path even after a row has been removed', async () => {
    const storage = new MediaFileStorageService({} as any, disk, {} as any, {} as any, { exists: async () => false } as any, {} as any);
    await expect(storage.deleteFile({ id: 1, relativeUri: '../outside/sentinel.txt' } as any, field.mediaStorageProvider)).resolves.toBe(false);
    expect(await fs.readFile(path.join(outside, 'sentinel.txt'), 'utf8')).toBe('unchanged');
  });

  it('rechecks migration paths at I/O time, including symlinks planted after planning', async () => {
    const transfer = new MediaTransferService(disk, {} as any, {} as any);
    const source = { kind: 'disk' as const, absolutePath: resolveDiskMediaPath('source.txt') };
    await fs.writeFile(source.absolutePath, 'safe source');
    const planned = resolveDiskMediaPath('linked/sentinel.txt');
    await fs.symlink(outside, path.join(getPublicMediaStorageDir(), 'linked'));
    for (const absolutePath of [path.join(outside, 'sentinel.txt'), planned]) {
      const invalid = { kind: 'disk' as const, absolutePath };
      await expect(transfer.copy(source, invalid, { sourceSize: 11 })).rejects.toThrow();
      await expect(transfer.copy(invalid, source, { sourceSize: 9 })).rejects.toThrow();
      await expect(transfer.stat(invalid, 'source')).rejects.toThrow();
      await expect(transfer.sameContent(invalid, source)).rejects.toThrow();
      await expect(transfer.delete(invalid)).rejects.toThrow();
      await expect(transfer.probeWritable(invalid)).rejects.toThrow();
    }
    expect(await fs.readdir(outside)).toEqual(['sentinel.txt']);
    expect(await fs.readFile(path.join(outside, 'sentinel.txt'), 'utf8')).toBe('unchanged');
    expect(await fs.readFile(source.absolutePath, 'utf8')).toBe('safe source');
  });

  it('prevents public static serving from reading symlinks or falling back to a directory index', async () => {
    await fs.symlink(path.join(outside, 'sentinel.txt'), path.join(getPublicMediaStorageDir(), 'link.txt'));
    await fs.symlink(path.join(outside, 'sentinel.txt'), path.join(getPublicMediaStorageDir(), 'index.html'));
    await fs.symlink(outside, path.join(getPublicMediaStorageDir(), 'linked-directory'));
    await fs.symlink(outside, path.join(getPublicMediaStorageDir(), 'media'));
    await fs.writeFile(path.join(getPublicMediaStorageDir(), 'sentinel.txt'), 'safe sibling');
    await fs.writeFile(path.join(getPublicMediaStorageDir(), 'safe.txt'), 'public bytes');
    const app = express();
    app.use('/media-files-storage', publicMediaMiddleware, express.static(getPublicMediaStorageDir()));
    await request(app).get('/media-files-storage/safe.txt').expect(200)
      .expect(response => expect(response.body.toString()).toBe('public bytes'));
    for (const url of ['link.txt', 'linked-directory/sentinel.txt', 'media/sentinel.txt', 'index.html', '%2e%2e%2foutside%2fsentinel.txt']) {
      await request(app).get(`/media-files-storage/${url}`).expect(403, '');
    }
    await request(app).get('/media-files-storage/').expect(403, '');
    await request(app).get('/media-files-storage/missing.txt').expect(404, '');
  });

  it('serves an opened descriptor even if the public filename becomes a symlink before streaming', async () => {
    const file = resolveDiskMediaPath('public.txt');
    await fs.writeFile(file, 'safe public bytes');
    const app = express();
    app.use('/media-files-storage', (_req, res, next) => {
      const setHeader = res.setHeader.bind(res);
      res.setHeader = ((name, value) => {
        // Content-Type is set after opening but before streaming the bytes.
        if (name === 'Content-Type') {
          fsSync.unlinkSync(file);
          fsSync.symlinkSync(path.join(outside, 'sentinel.txt'), file);
        }
        return setHeader(name, value);
      }) as typeof res.setHeader;
      next();
    }, publicMediaMiddleware);
    await request(app).get('/media-files-storage/public.txt').expect(200)
      .expect(response => expect(response.body.toString()).toBe('safe public bytes'));
  });

  it('failed stream cleanup preserves a replacement inode and the original source error', async () => {
    const file = resolveDiskMediaPath('partial.txt');
    const stream = Readable.from((async function* () {
      yield 'partial';
      await fs.rename(file, `${file}.old`);
      await fs.writeFile(file, 'replacement sentinel');
      throw new Error('original source error');
    })());
    // The exclusive primitive writes in place, so this exercises its inode-checked cleanup.
    await expect(disk.writeMediaStreamWithMetadata(file, stream)).rejects.toThrow('original source error');
    expect(await fs.readFile(file, 'utf8')).toBe('replacement sentinel');
  });

  it('does not attach media metadata to a replacement filename after a successful stream', async () => {
    const file = resolveDiskMediaPath('changed.txt');
    const stream = Readable.from((async function* () {
      yield 'original bytes';
      // Another writer creates the destination while this upload is still streaming.
      await fs.writeFile(file, 'replacement bytes');
    })());
    await expect(provider.storeStreams([[stream, 'changed.txt']], { id: 1 }, field)).rejects.toThrow('Media destination changed');
    expect(repo.createMedia).not.toHaveBeenCalled();
    expect(await fs.readFile(file, 'utf8')).toBe('replacement bytes');
  });

  it('deletion has no async gap in which a parent can be redirected to an outside directory', async () => {
    const parent = path.join(getPublicMediaStorageDir(), 'parent');
    await fs.mkdir(parent);
    await fs.writeFile(path.join(parent, 'sentinel.txt'), 'inside');
    const deletion = disk.deleteMedia(path.join(parent, 'sentinel.txt'));
    queueMicrotask(() => {
      fsSync.renameSync(parent, `${parent}.old`);
      fsSync.symlinkSync(outside, parent);
    });
    await deletion;
    expect(await fs.readFile(path.join(outside, 'sentinel.txt'), 'utf8')).toBe('unchanged');
  });

  it('reads through the opened descriptor when a parent is swapped while the request is pending', async () => {
    const parent = path.join(getPublicMediaStorageDir(), 'parent');
    await fs.mkdir(parent);
    await fs.writeFile(path.join(parent, 'sentinel.txt'), 'inside bytes');
    const pending = disk.readMediaStream(path.join(parent, 'sentinel.txt'));
    fsSync.renameSync(parent, `${parent}.old`);
    fsSync.symlinkSync(outside, parent);
    expect(await read(await pending)).toBe('inside bytes');
  });

  it('rejects hard-linked files for reads and deletes', async () => {
    await fs.link(path.join(outside, 'sentinel.txt'), path.join(getPublicMediaStorageDir(), 'hardlink.txt'));
    await expectBlocked('hardlink.txt');
  });

  it('rejects a media directory writable by untrusted OS users', async () => {
    if (typeof process.getuid !== 'function') return;
    await fs.chmod(getPublicMediaStorageDir(), 0o777);
    await expectBlocked('sentinel.txt');
  });

  it.each(['media/', 'media/.', '../media', '/absolute', 'media\\nested', 'media//nested'])(
    'fails closed for a directory configuration that could overlap public/private storage: %s', async directory => {
      process.env.AB_MEDIA_FILE_STORAGE_DIR = directory;
      await expectBlocked('sentinel.txt');
    },
  );

  it('public descriptor serving preserves HEAD, ranges, caching and download headers', async () => {
    await fs.writeFile(resolveDiskMediaPath('asset.png'), '0123456789');
    const app = express();
    app.use('/media-files-storage', publicMediaMiddleware);
    const full = await request(app).get('/media-files-storage/asset.png').expect(200);
    expect(full.body.toString()).toBe('0123456789');
    expect(full.headers['x-content-type-options']).toBe('nosniff');
    expect(full.headers['content-type']).toBe('image/png');
    await request(app).head('/media-files-storage/asset.png').expect(200).expect('Content-Length', '10');
    await request(app).get('/media-files-storage/asset.png').set('Range', 'bytes=2-5').expect(206)
      .expect('Content-Range', 'bytes 2-5/10').expect(response => expect(response.body.toString()).toBe('2345'));
    await request(app).get('/media-files-storage/asset.png').set('Range', 'bytes=-3').expect(206)
      .expect(response => expect(response.body.toString()).toBe('789'));
    await request(app).get('/media-files-storage/asset.png').set('Range', 'bytes=20-').expect(416);
    await request(app).get('/media-files-storage/asset.png').set('If-None-Match', full.headers.etag).expect(304);
    await fs.writeFile(path.join(getPublicMediaStorageDir(), '.hidden'), 'hidden fixture');
    await request(app).get('/media-files-storage/.hidden').expect(404);
  });

  it('closes public file descriptors on HEAD, conditional responses and invalid ranges', async () => {
    await fs.writeFile(resolveDiskMediaPath('asset.png'), '0123456789');
    const opened: number[] = [];
    const open = DiskFileService.prototype.openMediaFile;
    const spy = jest.spyOn(DiskFileService.prototype, 'openMediaFile').mockImplementation(function (filePath) {
      const result = open.call(this, filePath);
      opened.push(result.fd);
      return result;
    });
    try {
      const app = express();
      app.use('/media-files-storage', publicMediaMiddleware);
      const response = await request(app).head('/media-files-storage/asset.png').expect(200);
      await request(app).get('/media-files-storage/asset.png').set('If-None-Match', response.headers.etag).expect(304);
      await request(app).get('/media-files-storage/asset.png').set('Range', 'bytes=100-').expect(416);
      expect(opened).toHaveLength(3);
      for (const fd of opened) expect(() => fsSync.fstatSync(fd)).toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it('a parent swap during failed writing does not mask the source error or delete outside files', async () => {
    const parent = path.join(getPublicMediaStorageDir(), 'parent');
    await fs.mkdir(parent);
    const stream = Readable.from((async function* () {
      yield 'partial';
      fsSync.renameSync(parent, `${parent}.old`);
      fsSync.symlinkSync(outside, parent);
      throw new Error('original parent-swap error');
    })());
    await expect(disk.writeMediaStream(path.join(parent, 'sentinel.txt'), stream)).rejects.toThrow('original parent-swap error');
    expect(await fs.readFile(path.join(outside, 'sentinel.txt'), 'utf8')).toBe('unchanged');
  });

  it('migration publication refuses to overwrite a file created during the copy', async () => {
    const target = { kind: 'disk' as const, absolutePath: resolveDiskMediaPath('target.txt') };
    const s3: any = { readStream: async () => Readable.from((async function* () {
      yield 'copied bytes';
      await fs.writeFile(target.absolutePath, 'concurrent upload');
    })()) };
    const transfer = new MediaTransferService(disk, s3, {} as any);
    await expect(transfer.copy({ kind: 's3', bucket: 'test', key: 'x', region: 'r' }, target, { sourceSize: 12 }))
      .rejects.toMatchObject({ code: 'TARGET_KEY_CONFLICT' });
    expect(await fs.readFile(target.absolutePath, 'utf8')).toBe('concurrent upload');
    expect(await fs.readdir(getPublicMediaStorageDir())).toEqual(['target.txt']);
  });

  it('explicit migration overwrite replaces only the inspected target inode', async () => {
    const target = { kind: 'disk' as const, absolutePath: resolveDiskMediaPath('target.txt') };
    await fs.writeFile(target.absolutePath, 'old target');
    const before = await disk.statMedia(target.absolutePath);
    const s3: any = { readStream: async () => bytes() };
    const transfer = new MediaTransferService(disk, s3, {} as any);
    await transfer.copy({ kind: 's3', bucket: 'test', key: 'x', region: 'r' }, target, { sourceSize: 14, replaceTarget: before.identity });
    expect(await fs.readFile(target.absolutePath, 'utf8')).toBe('uploaded bytes');
    expect(await fs.readdir(getPublicMediaStorageDir())).toEqual(['target.txt']);
    s3.readStream = async () => Readable.from((async function* () {
      yield 'copied bytes';
      await fs.rename(target.absolutePath, `${target.absolutePath}.old`);
      await fs.writeFile(target.absolutePath, 'replacement target');
    })());
    const inspected = await disk.statMedia(target.absolutePath);
    await expect(transfer.copy({ kind: 's3', bucket: 'test', key: 'x', region: 'r' }, target, { sourceSize: 12, replaceTarget: inspected.identity }))
      .rejects.toMatchObject({ code: 'TARGET_KEY_CONFLICT' });
    expect(await fs.readFile(target.absolutePath, 'utf8')).toBe('replacement target');
  });

  it('migration cleanup preserves a replacement staging file', async () => {
    let staging: string;
    jest.spyOn(disk, 'publishMediaFile').mockImplementation((temp) => {
      staging = temp;
      fsSync.renameSync(temp, `${temp}.old`);
      fsSync.writeFileSync(temp, 'replacement staging file');
      throw new Error('publication failed');
    });
    const transfer = new MediaTransferService(disk, { readStream: async () => bytes() } as any, {} as any);
    await expect(transfer.copy({ kind: 's3', bucket: 'test', key: 'x', region: 'r' },
      { kind: 'disk', absolutePath: resolveDiskMediaPath('target.txt') }, { sourceSize: 14 })).rejects.toThrow('publication failed');
    expect(await fs.readFile(staging, 'utf8')).toBe('replacement staging file');
  });

  it('buffer uploads using the file-service factory enforce the media boundary too', async () => {
    const destination = resolveDiskMediaPath('buffer.txt');
    await fs.symlink(path.join(outside, 'sentinel.txt'), destination);
    await expect(disk.write(destination, 'buffer upload', { confinedMedia: true })).rejects.toThrow();
    expect(await fs.readFile(path.join(outside, 'sentinel.txt'), 'utf8')).toBe('unchanged');
  });
});
