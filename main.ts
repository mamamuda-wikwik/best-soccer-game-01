// Striker Showdown — the entrypoint (Node 22, standard library only).
// The game is the static files in game/ (index.html, style.css and its ES
// module, no library, no network request) and the screenshots in
// screenshots/. This program hands them in: it copies game/ and
// screenshots/ from beside this file to /output and writes
// /output/dossier.json, the summary the judge reads, with the vendored
// make.fun library.
//
// Outside the grader, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// The output directory never falls back to "." — if /output cannot be
// created (a read-only working directory, no env var), the program
// falls back to the OS temp directory so the run still completes.

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';
import { DOSSIER_MAX_BYTES, DOSSIER_MAX_IMAGES, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

// Resolve the output directory: the env var first, then /output, and
// the OS temp directory only if neither can be created. Never ".".
function resolveOutDir() {
  const candidates = [];
  if (process.env.MAKEFUN_OUTPUT_DIR) candidates.push(process.env.MAKEFUN_OUTPUT_DIR);
  candidates.push('/output');
  candidates.push(join(tmpdir(), 'striker-showdown-output'));
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      // Not writable here; try the next candidate.
    }
  }
  throw new Error('no writable output directory (tried MAKEFUN_OUTPUT_DIR, /output, and the OS temp directory)');
}

const out = resolveOutDir();
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
if (existsSync(join(here, 'screenshots'))) cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });

// The scorer's own caps (reference/gate.json): only text_max_bytes
// shapes the bytes; the others refuse an entry the scorer would refuse
// (more than 4 screenshots or one over 256 KiB; more than 993 files in
// game/ or 48 MiB of game files, in all, or a path under game/ over
// 1000 bytes).
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

try {
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, caps));
  console.log(`dossier written to ${join(out, 'dossier.json')}`);
} catch (err) {
  if (!(err instanceof DossierError)) throw err;
  console.error(`main.ts: no dossier.json written: ${err.message}`);
  console.error('Check that game/index.html exists, that screenshots/ holds 3 or 4 images of at most 256 KiB each, and that game/ stays under its file and size caps.');
  process.exitCode = 1;
}
