#!/usr/bin/env node
// Télécharge le modèle de sens (≈ 135 Mo, licence Apache 2.0) dans models/ et
// vérifie son empreinte. Ne fait rien s'il est déjà là. Lancer : npm run model
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MODEL } from '../src/pipeline/meaning.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'models');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

fs.mkdirSync(DIR, { recursive: true });
for (const { file, remote, sha256: expected } of MODEL.files) {
  const target = path.join(DIR, file);
  if (fs.existsSync(target) && sha256(fs.readFileSync(target)) === expected) {
    console.log(`${file} : déjà présent`);
    continue;
  }
  const url = `https://huggingface.co/${MODEL.repo}/resolve/${MODEL.revision}/${remote}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`${url} : HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const actual = sha256(buf);
  if (actual !== expected) throw new Error(`${file} : empreinte inattendue (${actual}), fichier refusé`);
  // Écrit d'un coup : une interruption ne laisse jamais un modèle à moitié téléchargé.
  fs.writeFileSync(`${target}.tmp`, buf);
  fs.renameSync(`${target}.tmp`, target);
  console.log(`${file} : ${(buf.length / 1e6).toFixed(0)} Mo téléchargés et vérifiés`);
}
