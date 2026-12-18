import * as fs from 'fs';
import * as path from 'path';
import type { Request, Response, NextFunction } from 'express';
import { pipeline } from 'stream/promises';
import { EXTENSION_TO_MIME_TYPE, getLowercaseFileExtension, INLINE_SAFE_EXTENSIONS } from 'src/constants/media-file-types';
import { setFileDownloadHeaders } from 'src/helpers/file-download.helper';
import { DiskFileService } from './disk-file.service';
import { resolveDiskMediaPath } from './media-storage-paths';

const disk = new DiskFileService();

type ByteRange = { start: number; end: number } | 'unsatisfiable' | undefined;

function singleRange(header: string, size: number): ByteRange {
  // Multiple ranges may be ignored and served as a full response. Never parse
  // them into an unbounded list or open the file again for a second range.
  if (!header || header.includes(',')) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return undefined;
  if (!size) return 'unsatisfiable';
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) return 'unsatisfiable';
  return { start, end: Math.min(end, size - 1) };
}

/** Serve the descriptor we validated. Passing to express.static would reopen the path. */
export async function publicMediaMiddleware(req: Request, res: Response, _next: NextFunction): Promise<void> {
  let fd: number | undefined;
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      res.status(405).end();
      return;
    }
    const key = decodeURIComponent(req.path.slice(1));
    if (key.split('/').some(part => part.startsWith('.') && part !== '.' && part !== '..')) {
      res.status(404).end();
      return;
    }
    // URL paths are literal, unlike legacy database keys carrying a folder prefix.
    const filePath = resolveDiskMediaPath(key, true, false);
    const opened = disk.openMediaFile(filePath);
    fd = opened.fd;
    const stat = opened.stat;
    const ext = getLowercaseFileExtension(path.basename(filePath)) ?? '';
    const inline = INLINE_SAFE_EXTENSIONS.has(ext);
    setFileDownloadHeaders(res, {
      fileName: path.basename(filePath),
      mimeType: inline ? EXTENSION_TO_MIME_TYPE[ext] : 'application/octet-stream',
      disposition: inline ? 'inline' : 'attachment',
      crossOriginResourcePolicy: true,
    });
    if (ext === 'svg') res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=0');
    res.setHeader('Last-Modified', stat.mtime.toUTCString());
    res.setHeader('ETag', `W/"${stat.ino.toString(16)}-${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`);
    if (req.fresh) {
      res.status(304).end();
      return;
    }
    const ifRange = req.get('If-Range');
    // A weak ETag cannot satisfy If-Range; date validators are compared at HTTP precision.
    const rangeAllowed = !ifRange || (!ifRange.includes('"') &&
      Date.parse(ifRange) >= Math.floor(stat.mtimeMs / 1000) * 1000);
    const range = req.method === 'GET' && rangeAllowed ? singleRange(req.get('Range'), stat.size) : undefined;
    if (range === 'unsatisfiable') {
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      res.status(416).end();
      return;
    }
    if (range) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${stat.size}`);
    }
    res.setHeader('Content-Length', range ? range.end - range.start + 1 : stat.size);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath, { fd, autoClose: true, ...range });
    fd = undefined; // Ownership transfers to the stream, including on client disconnect.
    await pipeline(stream, res);
  } catch (error: any) {
    if (res.headersSent) res.destroy();
    else res.status(error.code === 'ENOENT' ? 404 : 403).end();
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
