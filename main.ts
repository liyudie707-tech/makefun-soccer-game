// Tiny Turf Showdown — entry program for the make.fun "Make the best soccer game" bounty.
// Written by Muse for this entry. Run with Node 22 (which executes TypeScript directly):
//   MAKEFUN_OUTPUT_DIR=out node main.ts
// It stages the deliverable into the output directory: the static game from game/, the
// screenshots from screenshots/, and a dossier.json describing both, built with the
// vendored make.fun library in vendor/makefun-game.ts (used unmodified, as required).

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDossier,
  DOSSIER_MAX_BYTES,
  DOSSIER_MAX_IMAGES,
  DossierError,
  type DossierCaps,
} from './vendor/makefun-game.ts';

// Where this file lives is the repository root; everything is staged relative to it.
const root = fileURLToPath(new URL('.', import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// The gate's limits for this competition, handed to the dossier builder so an
// oversized deliverable fails here, locally, instead of at intake.
const caps: DossierCaps = {
  text_max_bytes: 163_840,
  screenshots: { max: DOSSIER_MAX_IMAGES, max_bytes: DOSSIER_MAX_BYTES },
  game_max_files: 993,
  game_max_bytes: 50_331_648,
  game_path_max_bytes: 1000,
};

function stage(from: string, to: string): void {
  if (!existsSync(from)) throw new Error(`missing ${from}: the entry is incomplete`);
  cpSync(from, to, { recursive: true });
}

mkdirSync(outDir, { recursive: true });
stage(join(root, 'game'), join(outDir, 'game'));
stage(join(root, 'screenshots'), join(outDir, 'screenshots'));

try {
  const dossier = buildDossier(outDir, caps);
  writeFileSync(join(outDir, 'dossier.json'), dossier);
  console.log(`main.ts: staged game/ and screenshots/ into ${outDir} and wrote dossier.json`);
} catch (err) {
  if (err instanceof DossierError) {
    console.error(`main.ts: the dossier builder refused this entry: ${err.message}`);
  } else {
    console.error(`main.ts: failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  process.exitCode = 1;
}
