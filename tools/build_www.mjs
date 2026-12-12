// Copy the static web app into www/, the folder Capacitor packs into the iOS app.
// The source stays where it is (GitHub Pages serves it from the repository root).
// Run from anywhere:  node tools/build_www.mjs   (or: npm run build)
import { cpSync, rmSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'www');
// Every top-level page (index.html, about.html, …), the manifest and the asset folders.
// sw.js stays out: the app doesn't use a service worker.
const FILES = [
  ...readdirSync(root).filter((f) => f.endsWith('.html')),
  'manifest.webmanifest', 'css', 'js', 'icons',
].filter((f) => existsSync(join(root, f)));

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const f of FILES) cpSync(join(root, f), join(out, f), { recursive: true });
console.log(`Copied ${FILES.join(', ')} to www/`);
