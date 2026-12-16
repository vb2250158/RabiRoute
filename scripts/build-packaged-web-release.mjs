import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWebPatch, verifyWebPatch, webPatchBackend, webPatchHash } from '../dist/manager/webPatchCatalog.js';

/** Bind the standard Web snapshot to the final, privacy-filtered runtime payload. */
export async function buildPackagedWebRelease(packageRoot) {
  const root = path.resolve(packageRoot);
  const output = path.join(root, 'dist', 'web-patches');
  const revision = await buildWebPatch(root, output);
  const candidateRoot = path.join(output, revision);
  const manifest = await verifyWebPatch(candidateRoot, revision);
  if (manifest.backend !== await webPatchBackend(root)) throw new Error('Packaged backend changed during Web snapshot construction.');
  await fs.copyFile(path.join(candidateRoot, 'manifest.json'), path.join(root, 'ribiwebgui', 'web-release.json'));
  return { revision, backend: manifest.backend, candidateRoot, files: manifest.files.length,
    legacyModules: manifest.modules.length, moduleDiagnostics: manifest.moduleDiagnostics ?? [] };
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
  return { revision, backend };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = process.argv.indexOf('--package-root');
  if (index < 0 || !process.argv[index + 1]) throw new Error('Usage: --package-root <final payload>');
  const action = process.argv.includes('--verify') ? verifyPackagedWebRelease : buildPackagedWebRelease;
  console.log(JSON.stringify(await action(process.argv[index + 1])));
}
