import { readdir, mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { digest, StaticRelease } from '../origin/assets.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = join(root, 'dist');
const assets = [];
for (const dir of ['catalog', 'intent', 'budget', 'transfer', 'navigation', 'station']) {
  const listing = (await readdir(join(root, dir))).sort();
  for (const name of listing) {
    if (!/\.(js|html|css)$/.test(name)) continue;
    const path = dir + '/' + name;
    const source = join(root, path);
    if (name.endsWith('.js')) {
      const check = spawnSync(process.execPath, ['--check', source], { encoding: 'utf8' });
      if (check.status !== 0) throw new Error(check.stderr);
    }
    await mkdir(dirname(join(out, path)), { recursive: true });
    await copyFile(source, join(out, path));
    const bytes = await readFile(source);
    assets.push({ path, bytes: bytes.length, sha256: digest(bytes) });
  }
}
const release = digest(JSON.stringify(assets)).slice(0, 16);
await writeFile(join(out, 'release.json'), JSON.stringify({ release, assets }, null, 2));
console.log(JSON.stringify((await StaticRelease.load(out)).describe()));
