import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = new URL('installer/', import.meta.url);
const exportsDir = fileURLToPath(
  new URL('../storage/exports/', import.meta.url),
);
const archive = join(exportsDir, 'dist.tar.gz');
const app = JSON.parse(
  execFileSync('tar', ['-xOf', archive, 'dist/package.json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }),
);
const { buildTarget, builtAt } = app.nocobase ?? {};
if (
  app.name !== 't-one' ||
  !buildTarget ||
  buildTarget.nodeMajor !== 24 ||
  !builtAt
) {
  throw new Error(
    '请先通过 pnpm build --tar 生成天王看板的 Node.js 24 部署包。',
  );
}

const stage = mkdtempSync(join(tmpdir(), 't-one-pack-'));
try {
  const manifest = JSON.parse(
    readFileSync(new URL('package.json', source), 'utf8'),
  );
  manifest.version = app.version;
  const platform = `${buildTarget.platform}-${buildTarget.arch}${buildTarget.libc === 'musl' ? '-musl' : ''}`;
  manifest.os = [buildTarget.platform];
  manifest.cpu = [buildTarget.arch];
  if (buildTarget.libc) manifest.libc = [buildTarget.libc];
  writeFileSync(
    join(stage, 'package.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  copyFileSync(new URL('t-one.mjs', source), join(stage, 't-one.mjs'));
  copyFileSync(archive, join(stage, 'dist.tar.gz'));
  const packageName = `${manifest.name}-${manifest.version}`;
  execFileSync('npm', ['pack', '--pack-destination', stage], {
    cwd: stage,
    stdio: 'inherit',
  });
  copyFileSync(
    join(stage, `${packageName}.tgz`),
    join(exportsDir, `${packageName}-${platform}.tgz`),
  );
} finally {
  rmSync(stage, { recursive: true, force: true });
}
