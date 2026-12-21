import * as path from 'path';
import * as fs from 'fs';
import { BadRequestException } from '@nestjs/common';
import { DEFAULT_MEDIA_FILE_STORAGE_DIR } from '../settings/default-settings-provider.service';

// URL prefix served by the public media descriptor handler.
// Fixed on purpose: it does not follow the on-disk location, so stored values such as
// menuIconUrl = "media-files-storage/x.png" keep working when the root moves.
export const PUBLIC_MEDIA_URL_PREFIX = 'media-files-storage';

export function getMediaStorageRoot(): string {
  return path.resolve(process.env.AB_MEDIA_FILE_STORAGE_ROOT || process.cwd());
}

export function getMediaStorageDirName(): string {
  const name = process.env.AB_MEDIA_FILE_STORAGE_DIR || DEFAULT_MEDIA_FILE_STORAGE_DIR;
  // The public/private directories must remain siblings. A trailing slash or
  // dot component would put the private directory beneath the public one.
  if (name.includes('\0') || name.includes('\\') || name.includes(':') || path.isAbsolute(name) ||
      name.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Invalid media storage directory configuration');
  }
  return name;
}

export function getPublicMediaStorageDir(): string {
  return path.join(getMediaStorageRoot(), getMediaStorageDirName());
}

export function getPrivateMediaStorageDir(): string {
  return path.join(getMediaStorageRoot(), `${getMediaStorageDirName()}-private`);
}

function invalidMediaPath(): never {
  throw new BadRequestException('Invalid filesystem media path');
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function assertTrustedDirectory(stat: fs.Stats): void {
  if (!stat.isDirectory()) invalidMediaPath();
  if (typeof process.getuid !== 'function') return;
  // An untrusted owner or writable non-sticky ancestor can rename a checked
  // directory underneath us. Sticky system temp directories are safe anchors.
  if ((stat.uid !== process.getuid() && stat.uid !== 0) ||
      ((stat.mode & 0o022) !== 0 && (stat.mode & 0o1000) === 0)) invalidMediaPath();
}

/**
 * Validate an already resolved internal path immediately before filesystem I/O.
 * Reject symlinks (including dangling ones) in the storage directory and all child
 * components. The configured storage root and its ancestors must be administrator-owned;
 * Node's portable filesystem API cannot prevent a privileged actor renaming parent
 * directories concurrently. Do not give upload users filesystem access to these folders.
 */
export function assertDiskMediaPath(filePath: string): void {
  if (typeof fs.constants.O_NOFOLLOW !== 'number') {
    throw new Error('Filesystem media storage requires O_NOFOLLOW support');
  }
  const storageRoot = getMediaStorageRoot();
  const roots = [getPublicMediaStorageDir(), getPrivateMediaStorageDir()];
  const root = roots.find(candidate => isWithin(candidate, filePath));
  if (!root || !isWithin(storageRoot, root) || !path.isAbsolute(filePath)) invalidMediaPath();

  let current = path.parse(filePath).root;
  const components = ['', ...path.relative(current, filePath).split(path.sep)];
  for (const component of components) {
    current = path.join(current, component);
    try {
      let stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) {
        // System aliases such as macOS /var are permitted above the configured
        // root, provided both the link owner and target directory are trusted.
        if (current === storageRoot || isWithin(storageRoot, current) ||
            (typeof process.getuid === 'function' && stat.uid !== 0 && stat.uid !== process.getuid())) invalidMediaPath();
        stat = fs.statSync(current);
        // Also inspect the target's ancestors: a secure-looking alias could lead
        // through an attacker-writable directory outside the lexical path.
        let canonical = fs.realpathSync(current);
        while (true) {
          assertTrustedDirectory(fs.statSync(canonical));
          const parent = path.dirname(canonical);
          if (parent === canonical) break;
          canonical = parent;
        }
      }
      if (current !== path.resolve(filePath)) assertTrustedDirectory(stat);
    } catch (error: any) {
      if (error.code === 'ENOENT') return; // Remaining components do not exist yet.
      throw error;
    }
  }
}

// Stored keys are relative, never caller-selected absolute filesystem paths. Legacy
// prefixes are accepted only for the provider's own visibility; they cannot switch roots.
export function resolveDiskMediaPath(fileName: string, isPublic = true, legacyPrefixes = true): string {
  if (typeof fileName !== 'string' || !fileName || fileName.includes('\0') || fileName.includes(':') ||
      fileName.includes('\\') || path.posix.isAbsolute(fileName) || path.win32.isAbsolute(fileName) ||
      /^[A-Za-z]:/.test(fileName)) invalidMediaPath();
  const dirName = getMediaStorageDirName();
  const ownPrefix = isPublic ? `${dirName}/` : `${dirName}-private/`;
  const otherPrefix = isPublic ? `${dirName}-private/` : `${dirName}/`;
  if (legacyPrefixes && fileName.startsWith(otherPrefix)) invalidMediaPath();
  const key = legacyPrefixes && fileName.startsWith(ownPrefix) ? fileName.slice(ownPrefix.length) : fileName;
  if (key.split('/').some(part => !part || part === '.' || part === '..')) invalidMediaPath();
  const root = isPublic ? getPublicMediaStorageDir() : getPrivateMediaStorageDir();
  const resolved = path.resolve(root, key);
  if (!isWithin(root, resolved)) invalidMediaPath();
  assertDiskMediaPath(resolved);
  return resolved;
}

// Maps a disk path inside the public media dir to its URL path ("media-files-storage/…",
// no leading slash). Returns null for anything outside the public dir.
export function toPublicMediaUrlPath(diskPath: string): string | null {
  const relative = path.relative(getPublicMediaStorageDir(), path.resolve(diskPath));
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null;
  }
  return `${PUBLIC_MEDIA_URL_PREFIX}/${relative.split(path.sep).join('/')}`;
}
