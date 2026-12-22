import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Sens des articles : un petit modèle multilingue transforme chaque article en
// vecteur; deux articles sur le même événement ont des vecteurs proches, même
// sans mot commun (« drame migratoire à Lampedusa », « migrant shipwreck »).
// Tout tourne pendant la construction, sans clé ni service externe. Si le modèle
// manque, le regroupement revient aux mots seuls (voir cluster.js).

// Version et empreintes figées : le fichier téléchargé doit être exactement
// celui sur lequel les réglages de config/cluster-model.json ont été faits.
export const MODEL = {
  name: 'paraphrase-multilingual-MiniLM-L12-v2',
  repo: 'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
  revision: '2c4055b12046f11709e9df2c122e59ffbdc2f900',
  files: [
    { file: 'model.onnx', remote: 'onnx/model_quantized.onnx', sha256: '66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc' },
    { file: 'tokenizer.json', remote: 'tokenizer.json', sha256: 'b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441' },
  ],
};
export const DIM = 384;
const MAX_TOKENS = 128;
const BATCH = 32;
const SEP = 2; // </s>, fin de texte

// Étiquettes de rubrique qui ne disent rien de l'événement (« EN DIRECT – »,
// « [VIDÉO] »). Sans ponctuation, ce n'en est pas une : « Live Nation ».
const LABELS = /^(?:\[[^\]]{2,20}\]|(?:en direct|direct|en images?|vid[ée]os?|reportage|exclusi(?:f|ve)|live|watch|breaking|updated?)\s*[:.|–—-]+\s)\s*/iu;
// Le modèle lit mal les titres qui crient (« DÉBAT DES CHEFS ») : on remet en
// minuscules les suites de mots en capitales et les longs mots isolés, pas les sigles.
const CAPS_RUN = /\p{Lu}[\p{Lu}'’-]+(?:\s+[\p{Lu}'’-]{2,})+|\p{Lu}{7,}/gu;
export function calmTitle(title) {
  const bare = title.replace(LABELS, '');
  return (bare.length > 12 ? bare : title).replace(CAPS_RUN, (m) => m[0] + m.slice(1).toLowerCase());
}

// Le chapeau au-delà de 240 caractères ajoute surtout du contexte général.
const textOf = (a) => `${calmTitle(a.title)}. ${(a.description || '').slice(0, 240)}`;
const keyOf = (text) => createHash('sha1').update(text).digest('hex').slice(0, 20);

export function modelReady(dir) {
  return MODEL.files.every(({ file }) => fs.existsSync(path.join(dir, file)));
}

async function loadEncoder(dir) {
  const [{ Tokenizer }, { default: ort }] = await Promise.all([import('@huggingface/tokenizers'), import('onnxruntime-node')]);
  const tokenizer = new Tokenizer(JSON.parse(fs.readFileSync(path.join(dir, 'tokenizer.json'), 'utf8')), {});
  const session = await ort.InferenceSession.create(path.join(dir, 'model.onnx'), { logSeverityLevel: 3 });
  return async (texts) => {
    const ids = texts.map((t) => {
      const all = tokenizer.encode(t).ids;
      return all.length > MAX_TOKENS ? [...all.slice(0, MAX_TOKENS - 1), SEP] : all;
    });
    const n = ids.length, len = Math.max(...ids.map((x) => x.length));
    const input = new BigInt64Array(n * len), mask = new BigInt64Array(n * len);
    ids.forEach((row, r) => row.forEach((id, c) => { input[r * len + c] = BigInt(id); mask[r * len + c] = 1n; }));
    const tensor = (data) => new ort.Tensor('int64', data, [n, len]);
    const feeds = { input_ids: tensor(input), attention_mask: tensor(mask), token_type_ids: tensor(new BigInt64Array(n * len)) };
    const out = await session.run(Object.fromEntries(session.inputNames.map((k) => [k, feeds[k]])));
    const hidden = out[session.outputNames[0]].data;
    // Moyenne des jetons, sans le remplissage.
    return ids.map((row, r) => {
      const v = new Float32Array(DIM);
      for (let c = 0; c < row.length; c++) for (let d = 0; d < DIM; d++) v[d] += hidden[(r * len + c) * DIM + d];
      return v;
    });
  };
}

// Vecteur compact (1 octet par dimension) : 4 fois plus petit dans le cache,
// sans effet mesurable sur les similarités.
export function pack(v) {
  let max = 0;
  for (const x of v) max = Math.max(max, Math.abs(x));
  return Int8Array.from(v, (x) => Math.round((x / (max || 1)) * 127));
}

const cacheFiles = (dir) => [path.join(dir, 'meaning.json'), path.join(dir, 'meaning.bin')];

export function readCache(dir) {
  const [index, data] = cacheFiles(dir);
  try {
    const { model, keys } = JSON.parse(fs.readFileSync(index, 'utf8'));
    const buf = fs.readFileSync(data);
    if (model !== MODEL.revision || buf.length !== keys.length * DIM) return new Map();
    return new Map(keys.map((k, i) => [k, new Int8Array(buf.buffer, buf.byteOffset + i * DIM, DIM)]));
  } catch {
    return new Map();
  }
}

export function writeCache(dir, cache) {
  const [index, data] = cacheFiles(dir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(index, JSON.stringify({ model: MODEL.revision, keys: [...cache.keys()] }));
  fs.writeFileSync(data, Buffer.concat([...cache.values()].map((v) => Buffer.from(v.buffer, v.byteOffset, DIM))));
}

// Vecteurs de tous les articles. Seuls les nouveaux passent dans le modèle; le
// cache rendu ne garde que les articles encore présents.
export async function embedArticles(articles, { modelDir, cache = new Map(), encoder = null } = {}) {
  const texts = articles.map(textOf), keys = texts.map(keyOf);
  const next = new Map();
  const todo = new Map();
  keys.forEach((k, i) => { if (cache.has(k)) next.set(k, cache.get(k)); else todo.set(k, texts[i]); });
  if (todo.size) {
    const encode = encoder || await loadEncoder(modelDir);
    // Textes de longueur voisine ensemble : moins de remplissage, calcul plus rapide.
    const queue = [...todo].sort((a, b) => a[1].length - b[1].length);
    for (let i = 0; i < queue.length; i += BATCH) {
      const part = queue.slice(i, i + BATCH);
      const vectors = await encode(part.map(([, text]) => text));
      part.forEach(([k], j) => next.set(k, pack(vectors[j])));
    }
  }
  return { vectors: keys.map((k) => next.get(k)), cache: next, computed: todo.size };
}
