/**
 * Builds release/ShotLab and a zip of it: a folder that runs on any 64-bit Windows computer by
 * double-clicking "Start ShotLab.cmd", without installing anything.
 */
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const release = path.join(root, 'release');
const target = path.join(release, 'ShotLab');
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('The portable folder contains node.exe and must be built on 64-bit Windows');
}

/** Everything that ends up inside the bundles, with its licence text. */
async function collectLicences() {
  const bundled = [
    ...Object.keys(manifest.dependencies),
    'react',
    'react-dom',
    'lucide-react',
    '@fontsource-variable/geist',
    '@fontsource-variable/geist-mono',
  ];
  const seen = new Map();
  const visit = async (name) => {
    if (seen.has(name)) return;
    const folder = path.join(root, 'node_modules', name);
    const info = JSON.parse(await readFile(path.join(folder, 'package.json'), 'utf8'));
    const files = await readdir(folder);
    const file = files.find((entry) => /^licen[cs]e/i.test(entry));
    const text = file ? await readFile(path.join(folder, file), 'utf8') : '';
    seen.set(name, `${name} ${info.version} (${info.license ?? 'see text'})\n\n${text.trim()}\n`);
    for (const dependency of Object.keys(info.dependencies ?? {})) await visit(dependency);
  };
  for (const name of bundled) await visit(name);
  const node = await readFile(path.join(path.dirname(process.execPath), 'LICENSE'), 'utf8').catch(
    () => 'See https://github.com/nodejs/node/blob/main/LICENSE',
  );
  const parts = [...seen.values(), `Node.js ${process.version}\n\n${node.trim()}\n`];
  return parts.join(`\n${'-'.repeat(80)}\n\n`);
}

await rm(release, { recursive: true, force: true });
await mkdir(target, { recursive: true });
await cp(path.join(root, 'dist'), path.join(target, 'dist'), {
  recursive: true,
  filter: (source) => !source.endsWith('.map'),
});
await cp(process.execPath, path.join(target, 'node.exe'));
await cp(path.join(root, 'Start ShotLab.cmd'), path.join(target, 'Start ShotLab.cmd'));
await cp(path.join(root, 'docs', 'portable-readme.txt'), path.join(target, 'Read me.txt'));
await writeFile(path.join(target, 'Licences.txt'), await collectLicences());
// Tells Node that the bundles are modules.
const { name, version } = manifest;
await writeFile(
  path.join(target, 'package.json'),
  `${JSON.stringify({ name, version, private: true, type: 'module' }, null, 2)}\n`,
);

const zip = path.join(release, `ShotLab-${version}.zip`);
// The tar of Windows can write zip files; another tar on the PATH may not.
const tar = path.join(process.env['SystemRoot'] ?? 'C:/Windows', 'System32', 'tar.exe');
execFileSync(tar, ['-a', '-c', '-f', zip, '-C', release, 'ShotLab']);
console.log(`Portable folder: ${target}\nZip file: ${zip}`);
