import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const mediaTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
]);

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readAssetName(path) {
  const dot = path.lastIndexOf('.');
  const type = mediaTypes.get(path.slice(dot));
  if (!type || !/^[a-z0-9-]+(?:\/[a-z0-9-]+)*\.(html|css|js)$/.test(path)) {
    throw new Error('Unexpected file in release index');
  }
  return type;
}

export class StaticRelease {
  #files;
  #index;

  constructor(files, index) {
    this.#files = files;
    this.#index = index;
  }

  static async load(folder) {
    const indexPath = join(folder, 'release.json');
    const raw = JSON.parse(await readFile(indexPath, 'utf8'));
    if (!Array.isArray(raw.assets) || !raw.assets.length) {
      throw new Error('Build produced no browser assets');
    }
    const files = new Map();
    for (const asset of raw.assets) {
      const type = readAssetName(asset.path);
      const bytes = await readFile(join(folder, asset.path));
      const checksum = digest(bytes);
      if (checksum !== asset.sha256 || bytes.length !== asset.bytes) {
        throw new Error('Build integrity mismatch for ' + asset.path);
      }
      if (files.has('/' + asset.path)) {
        throw new Error('Duplicate asset ' + asset.path);
      }
      files.set('/' + asset.path, { type, bytes, checksum });
    }
    if (!files.has('/station/index.html') || !files.has('/station/main.js')) {
      throw new Error('Release missing browser entrypoint');
    }
    return new StaticRelease(files, raw);
  }

  describe() {
    return {
      id: this.#index.release,
      files: this.#files.size,
      bytes: this.#index.assets.reduce((sum, asset) => sum + asset.bytes, 0),
    };
  }

  serve(path, request, response) {
    const name = path === '/' ? '/station/index.html' : path;
    const asset = this.#files.get(name);
    if (!asset) {
      return false;
    }
    const etag = '"' + asset.checksum + '"';
    if (request.headers['if-none-match'] === etag) {
      response.writeHead(304, { ETag: etag });
      response.end();
      return true;
    }
    response.writeHead(200, {
      'Content-Type': asset.type,
      'Content-Length': asset.bytes.length,
      'Cache-Control': 'no-cache',
      ETag: etag,
    });
    response.end(request.method === 'HEAD' ? undefined : asset.bytes);
    return true;
  }
}
