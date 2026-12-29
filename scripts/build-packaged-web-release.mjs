import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWebPatch, verifyWebPatch, webPatchBackend, webPatchHash } from '../dist/manager/webPatchCatalog.js';

/** Bind the standard Web snapshot to the final, privacy-filtered runtime payload. */
export async function buildPackagedWebRelease(packageRoot, outputRoot) {
  const root = path.resolve(packageRoot);
  const output = outputRoot ?? path.join(root, 'dist', 'web-patches');
  const revision = await buildWebPatch(root, output);
  const candidateRoot = path.join(output, revision);
  const manifest = await verifyWebPatch(candidateRoot, revision);
  if (manifest.backend !== await webPatchBackend(root)) throw new Error('Packaged backend changed during Web snapshot construction.');
  await fs.copyFile(path.join(candidateRoot, 'manifest.json'), path.join(root, 'ribiwebgui', 'web-release.json'));
  return { revision, backend: manifest.backend, candidateRoot, files: manifest.files.length,
    legacyModules: manifest.modules.length, moduleDiagnostics: manifest.moduleDiagnostics ?? [] };
}

// The developer producer may only copy a runtime. Use the final staged files
// and the same manifest builder as Setup. A source-mode patch cache belongs
// to its original backend and must never become an installed revision.
export async function buildDeveloperWebRelease(packageRoot) {
  const root = path.resolve(packageRoot);
  const web = path.join(root, 'ribiwebgui');
  const archive = path.join(web, 'web-release.zip');
  const temporary = await fs.mkdtemp(path.join(root, '.web-snapshot-'));
  try {
    const { revision, backend, candidateRoot, files } = await buildPackagedWebRelease(root, temporary);
    const manifest = JSON.parse(await fs.readFile(path.join(web, 'web-release.json'), 'utf8'));
    const expected = new Map(manifest.files.map(item => [item.path, item.sha256]));
    expected.set('manifest.json', revision);

    const { default: yazl } = await import('yazl');
    const zip = new yazl.ZipFile();
    for (const name of [...expected.keys()].sort()) {
      zip.addFile(path.join(candidateRoot, name), name, { mtime: new Date(2020, 0, 1), forceDosTimestamp: true, mode: 0o100644 });
    }
    const writing = pipeline(zip.outputStream, createWriteStream(archive, { flags: 'wx' }));
    zip.on('error', error => zip.outputStream.destroy(error));
    zip.end();
    await writing;
    await verifyArchive(archive, expected);
    const info = { schemaVersion: 1, revision, backend, manifest: 'web-release.json',
      archive: 'web-release.zip', archiveSha256: await hashStream(createReadStream(archive)) };
    await fs.writeFile(path.join(web, 'web-release-info.json'), JSON.stringify(info), { flag: 'wx' });
    return { revision, backend, files, archiveSha256: info.archiveSha256 };
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

async function hashStream(stream) {
  const hash = createHash('sha256');
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

// Read back entries without extracting user-controlled paths into the package.
async function verifyArchive(filename, expected) {
  const { default: yauzl } = await import('yauzl');
  const archive = await promisify(yauzl.open)(filename, { lazyEntries: true, autoClose: false, strictFileNames: true });
  const entryStream = promisify(archive.openReadStream.bind(archive));
  try {
    await new Promise((resolve, reject) => {
      archive.once('error', reject);
      archive.once('end', resolve);
      archive.on('entry', async entry => {
        try {
          const hash = expected.get(entry.fileName);
          if (!hash || hash !== await hashStream(await entryStream(entry))) {
            throw new Error('Unexpected, duplicate or changed Web archive entry: ' + entry.fileName);
          }
          expected.delete(entry.fileName);
          archive.readEntry();
        } catch (error) { reject(error); }
      });
      archive.readEntry();
    });
    if (expected.size) throw new Error('Incomplete Web archive.');
  } finally { archive.close(); }
}

/** Verify the actual distribution after all generated metadata and smoke checks. */
export async function verifyPackagedWebRelease(packageRoot) {
  const web = path.join(packageRoot, 'ribiwebgui');
  const [info, raw, backend] = await Promise.all([
    fs.readFile(path.join(web, 'web-release-info.json'), 'utf8').then(JSON.parse),
    fs.readFile(path.join(web, 'web-release.json')),
    webPatchBackend(packageRoot)
  ]);
  const revision = webPatchHash(raw);
  if (revision !== info.revision || backend !== info.backend || JSON.parse(raw.toString('utf8')).backend !== backend) {
    throw new Error('The packaged Web manifest or backend changed after the Web archive was created.');
  }
  if (info.archiveSha256 !== undefined && (info.archive !== 'web-release.zip' || info.manifest !== 'web-release.json'
    || info.archiveSha256 !== await hashStream(createReadStream(path.join(web, 'web-release.zip'))))) {
    throw new Error('The packaged Web archive changed after publication.');
  }
  return { revision, backend };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = process.argv.indexOf('--package-root');
  if (index < 0 || !process.argv[index + 1]) throw new Error('Usage: --package-root <final payload>');
  const action = process.argv.includes('--verify') ? verifyPackagedWebRelease
    : process.argv.includes('--archive') ? buildDeveloperWebRelease : buildPackagedWebRelease;
  console.log(JSON.stringify(await action(process.argv[index + 1])));
}
