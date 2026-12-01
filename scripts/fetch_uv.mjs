// Usage: node scripts/fetch_uv.mjs <version> <dest>
// Downloads the pinned uv release from GitHub Releases, verifies SHA-256, extracts into <dest>.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, copyFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const PINNED = {
  '0.13.11': {
    'win32-x64': { asset: 'uv-x86_64-pc-windows-msvc.zip', sha256: 'a3d41202a941be98284f1bd00dd469e9a2450e2207885b1db85b8680ba843b8b' },
    'darwin-arm64': { asset: 'uv-aarch64-apple-darwin.tar.gz', sha256: '616883f2325f29ae6788147da00ad262cadd54eae17c8c79c61f848697deefbd' },
    'linux-x64': { asset: 'uv-x86_64-unknown-linux-gnu.tar.gz', sha256: '302504ac093f11a479d0618c2ebacd08ebeae16eb396b95a306a303a1a5ae6e3' },
  },
};

const [version, dest] = process.argv.slice(2);
if (!version || !dest) { console.error('usage: fetch_uv.mjs <version> <dest>'); process.exit(2); }
const entry = PINNED[version]?.[`${process.platform}-${process.arch}`];
if (!entry) { console.error(`no pinned uv ${version} for ${process.platform}-${process.arch}`); process.exit(2); }

const url = `https://github.com/astral-sh/uv/releases/download/${version}/${entry.asset}`;
const res = await fetch(url);
if (!res.ok) { console.error(`download failed: ${res.status} ${url}`); process.exit(1); }
const buf = Buffer.from(await res.arrayBuffer());
const got = createHash('sha256').update(buf).digest('hex');
if (got !== entry.sha256) { console.error(`SHA-256 mismatch for ${entry.asset}: expected ${entry.sha256}, got ${got}`); process.exit(1); }

const work = mkdtempSync(join(tmpdir(), 'uv-fetch-'));
const archive = join(work, entry.asset);
writeFileSync(archive, buf);
const ex = join(work, 'x'); mkdirSync(ex);
const r = spawnSync(process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-xf', archive, '-C', ex], { stdio: 'inherit' });
if (r.status !== 0) { console.error('extract failed'); process.exit(1); }

mkdirSync(dest, { recursive: true });
const copyBins = (dir) => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) copyBins(p);
    else if (/^(uv|uvx|uvw)(\.exe)?$/.test(f)) copyFileSync(p, join(dest, f));
  }
};
copyBins(ex);
rmSync(work, { recursive: true, force: true });
console.log(`uv ${version} installed to ${dest}`);
