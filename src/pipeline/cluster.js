import fs from 'node:fs';
import { tokenize, properNouns } from './text.js';
import { articlePlaces } from './places.js';

// Regroupement d'articles en « histoires ». Deux méthodes :
//
// 1. Par le sens (méthode normale). Pour chaque paire d'articles proches, on
//    estime la probabilité qu'ils parlent du même événement, à partir des mots
//    communs et du sens (meaning.js). Les groupes fusionnent ensuite tant que
//    cette probabilité reste assez haute, en moyenne, entre TOUS leurs articles.
// 2. Par les mots seuls, si le modèle de sens n'est pas disponible.

const MODEL = JSON.parse(fs.readFileSync(new URL('../../config/cluster-model.json', import.meta.url), 'utf8'));

const TITLE_WEIGHT = 2.2;
const DESC_WEIGHT = 1;
const PROPER_BOOST = 1.6;
const MAX_TERMS = 40;

// Dans un titre à l'anglaise (« Bills Mafia Fans Brawl »), tous les mots portent
// une majuscule : elle n'y signale plus un nom propre.
function isTitleCase(title) {
  const words = title.split(/\s+/).filter((w) => /^\p{L}{4,}/u.test(w));
  return words.length > 3 && words.filter((w) => /^\p{Lu}/u.test(w)).length >= 0.7 * words.length;
}

function termFrequencies(article) {
  const description = (article.description || '').slice(0, 240);
  const tf = new Map();
  const add = (tokens, w) => { for (const t of tokens) tf.set(t, (tf.get(t) || 0) + w); };
  add(tokenize(article.title), TITLE_WEIGHT);
  add(tokenize(description), DESC_WEIGHT);
  const proper = properNouns(isTitleCase(article.title) ? description : `${article.title}. ${description}`);
  for (const t of proper) if (tf.has(t)) tf.set(t, tf.get(t) * PROPER_BOOST);
  return tf;
}

function normalizeVec(vec) {
  let norm = 0;
  for (const v of vec.values()) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (const [k, v] of vec) vec.set(k, v / norm);
  return vec;
}

function cosine(a, b) {
  if (a.size > b.size) [a, b] = [b, a];
  let dot = 0;
  for (const [k, v] of a) { const w = b.get(k); if (w) dot += v * w; }
  return dot;
}

function documentFrequencies(lists) {
  const df = new Map();
  for (const m of lists) for (const t of m.keys()) df.set(t, (df.get(t) || 0) + 1);
  return df;
}

export function buildVectors(articles) {
  const tfs = articles.map(termFrequencies);
  const df = documentFrequencies(tfs);
  const n = articles.length;
  return tfs.map((tf) => {
    const vec = new Map();
    // Les termes uniques (df = 1) restent dans le vecteur : ils ne relient rien,
    // mais pèsent dans la norme et évitent qu'un seul mot commun suffise.
    for (const [t, f] of tf) vec.set(t, (1 + Math.log(f)) * Math.log(1 + n / df.get(t)));
    const top = [...vec.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_TERMS);
    return normalizeVec(new Map(top));
  });
}

// Paires d'articles qui partagent au moins un de leurs termes les plus
// distinctifs. maxPosting écarte les termes trop répandus (« Trump »).
function* sharedTermPairs(vectors, df, { terms, maxPosting }) {
  const index = new Map();
  vectors.forEach((vec, i) => {
    const top = [...vec.entries()].filter(([t]) => df.get(t) > 1).sort((a, b) => b[1] - a[1]).slice(0, terms);
    for (const [t] of top) {
      if (!index.has(t)) index.set(t, []);
      index.get(t).push(i);
    }
  });
  yield* pairsWithin(index, maxPosting);
}

// Toutes les paires d'articles rangées sous une même clé, une seule fois chacune.
function* pairsWithin(index, maxPosting, seen = new Set()) {
  for (const posting of index.values()) {
    if (posting.length > maxPosting) continue;
    for (let x = 0; x < posting.length; x++) {
      for (let y = x + 1; y < posting.length; y++) {
        const i = Math.min(posting[x], posting[y]), j = Math.max(posting[x], posting[y]);
        const key = i * 1e6 + j;
        if (seen.has(key)) continue;
        seen.add(key);
        yield [i, j];
      }
    }
  }
}

const sameArticle = (a, b) => a.sourceId === b.sourceId && a.title === b.title;

// ---------- 1. Par le sens ----------

// Vecteurs de sens centrés (on retire ce que toutes les nouvelles ont en commun)
// et ramenés à la longueur 1 : leur produit va de 0 (rien à voir) à 1 (identiques).
function centered(vectors) {
  const dim = MODEL.mean.length;
  const out = new Float32Array(vectors.length * dim);
  vectors.forEach((v, i) => {
    let norm = 0;
    for (let k = 0; k < dim; k++) norm += v[k] * v[k];
    norm = Math.sqrt(norm) || 1;
    let after = 0;
    for (let k = 0; k < dim; k++) { const x = v[k] / norm - MODEL.mean[k]; out[i * dim + k] = x; after += x * x; }
    after = Math.sqrt(after) || 1;
    for (let k = 0; k < dim; k++) out[i * dim + k] /= after;
  });
  return (i, j) => {
    let dot = 0;
    for (let k = 0, a = i * dim, b = j * dim; k < dim; k++) dot += out[a + k] * out[b + k];
    return Math.max(0, dot);
  };
}

// Lieux de chaque article : deux séismes au même vocabulaire, l'un en Turquie et
// l'autre près de Pau, sont deux nouvelles.
function placeSets(articles) {
  return articles.map((a) => {
    const found = a.mentions ? articlePlaces(a.mentions) : [];
    return { countries: new Set(found.map((p) => p.country).filter(Boolean)), precise: new Set(found.filter((p) => p.precise).map((p) => p.id)) };
  });
}
const disjoint = (a, b) => a.size > 0 && b.size > 0 && ![...a].some((x) => b.has(x));

// Indices décrivant une paire, dans l'ordre des poids de config/cluster-model.json.
export function pairFeatures({ words, meaning, distinctive, gapDays, otherLang, otherCountry, otherPlace, samePlace }) {
  return [
    1, words, meaning, meaning * meaning, words * meaning,
    distinctive <= 1 ? 1 : 0, // un seul mot distinctif commun : souvent une coïncidence
    Math.max(0, gapDays - 1),
    otherLang ? 1 : 0, otherLang ? meaning : 0,
    otherCountry ? 1 : 0, otherPlace ? 1 : 0, samePlace ? 1 : 0,
  ];
}

// Paires de langues différentes qui citent le même lieu : « deux ours polaires
// abattus en Islande » et « polar bears killed in Iceland » n'ont aucun mot commun.
function* sharedPlacePairs(articles, places) {
  const index = new Map();
  places.forEach(({ countries, precise }, i) => {
    for (const key of [...countries, ...precise]) {
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(i);
    }
  });
  for (const [i, j] of pairsWithin(index, 1500)) if (articles[i].lang !== articles[j].lang) yield [i, j];
}

export function* candidatePairs(articles, vectors, meaningVectors) {
  const df = documentFrequencies(vectors);
  const n = articles.length;
  const meaningOf = centered(meaningVectors);
  const times = articles.map((a) => Date.parse(a.published) || 0);
  const places = placeSets(articles);
  const isDistinctive = (t) => Math.log(1 + n / df.get(t)) > 0.45 * Math.log(n);
  const distinctive = vectors.map((v) => new Set([...v.keys()].filter(isDistinctive)));
  const describe = (i, j, words, meaning) => {
    const [small, large] = distinctive[i].size < distinctive[j].size ? [distinctive[i], distinctive[j]] : [distinctive[j], distinctive[i]];
    let shared = 0;
    for (const t of small) if (large.has(t)) shared++;
    return [i, j, pairFeatures({
      words, meaning, distinctive: shared,
      gapDays: Math.abs(times[i] - times[j]) / 8.64e7,
      otherLang: articles[i].lang !== articles[j].lang,
      otherCountry: disjoint(places[i].countries, places[j].countries),
      otherPlace: disjoint(places[i].precise, places[j].precise),
      samePlace: [...places[i].precise].some((x) => places[j].precise.has(x)),
    })];
  };
  const done = new Set();
  for (const [i, j] of sharedTermPairs(vectors, df, { terms: 18, maxPosting: 600 })) {
    const words = cosine(vectors[i], vectors[j]);
    if (words < 0.04) continue;
    done.add(i * 1e6 + j);
    const meaning = meaningOf(i, j);
    if (meaning < 0.1 && words < 0.3) continue;
    yield describe(i, j, words, meaning);
  }
  for (const [i, j] of sharedPlacePairs(articles, places)) {
    if (done.has(i * 1e6 + j)) continue;
    const meaning = meaningOf(i, j);
    if (meaning >= 0.5) yield describe(i, j, cosine(vectors[i], vectors[j]), meaning);
  }
}

function groupByMeaning(articles, vectors, meaningVectors, thresholds) {
  const edges = [];
  for (const [i, j, features] of candidatePairs(articles, vectors, meaningVectors)) {
    const p = sameArticle(articles[i], articles[j]) ? 1 : 1 / (1 + Math.exp(-features.reduce((sum, x, k) => sum + x * MODEL.weights[k], 0)));
    if (p > 0.03) edges.push([i, j, p]);
  }
  return averageLinkage(articles.length, edges, thresholds);
}

// File de priorité : la meilleure fusion possible en tête.
class MaxHeap {
  items = [];

  push(item) {
    const a = this.items;
    let i = a.push(item) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (a[parent][0] >= a[i][0]) break;
      [a[parent], a[i]] = [a[i], a[parent]];
      i = parent;
    }
  }

  pop() {
    const a = this.items;
    const top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        const left = 2 * i + 1, right = left + 1;
        let best = i;
        if (left < a.length && a[left][0] > a[best][0]) best = left;
        if (right < a.length && a[right][0] > a[best][0]) best = right;
        if (best === i) break;
        [a[best], a[i]] = [a[i], a[best]];
        i = best;
      }
    }
    return top;
  }
}

// Fusionne toujours les deux groupes les plus proches, jusqu'à ce que la
// probabilité moyenne entre leurs articles tombe sous le seuil. Une paire sans
// lien compte pour 0 : un intrus qui ne ressemble qu'à un seul article d'un
// groupe n'y entre pas. Une histoire de deux articles demande un lien plus sûr.
export function averageLinkage(n, edges, { group, pair }) {
  const members = Array.from({ length: n }, (_, i) => [i]);
  const links = Array.from({ length: n }, () => new Map()); // somme des probabilités vers chaque groupe voisin
  const version = new Int32Array(n); // périme les fusions calculées avant un changement
  const heap = new MaxHeap();
  const propose = (a, b) => heap.push([links[a].get(b) / (members[a].length * members[b].length), a, b, version[a], version[b]]);
  for (const [i, j, p] of edges) { links[i].set(j, p); links[j].set(i, p); }
  for (const [i, j] of edges) propose(i, j);

  while (heap.items.length) {
    const [mean, a, b, va, vb] = heap.pop();
    if (mean < group) break;
    if (!members[a] || !members[b] || version[a] !== va || version[b] !== vb) continue;
    if (members[a].length + members[b].length === 2 && mean < pair) continue;
    const [keep, drop] = links[a].size >= links[b].size ? [a, b] : [b, a];
    links[keep].delete(drop);
    for (const [c, sum] of links[drop]) {
      links[c].delete(drop);
      if (c === keep) continue;
      const total = (links[keep].get(c) || 0) + sum;
      links[keep].set(c, total);
      links[c].set(keep, total);
    }
    members[keep].push(...members[drop]);
    members[drop] = null;
    links[drop].clear();
    version[keep]++;
    for (const c of links[keep].keys()) propose(keep, c);
  }
  return members.filter(Boolean);
}

// ---------- 2. Par les mots seuls (repli) ----------

// Deux articles publiés à plus d'un jour d'écart parlent rarement du même
// événement, même avec le même vocabulaire (« Ukraine », « Trump »). Leur
// similarité baisse avec l'écart : × 0,67 à 48 h, × 0,4 à partir de 67 h.
// Sans cela, un grand sujet suivi plusieurs jours devient une seule histoire
// qui garde son titre de lundi et reste en tête jusqu'à vendredi.
const timeFactor = (hours) => (hours <= 24 ? 1 : Math.max(0.4, 1 - (hours - 24) / 72));

function groupByWords(articles, vectors, { edgeThreshold = 0.2, mergeThreshold = 0.12 } = {}) {
  const times = articles.map((a) => Date.parse(a.published) || 0);
  const edges = [];
  for (const [i, j] of sharedTermPairs(vectors, documentFrequencies(vectors), { terms: 15, maxPosting: 400 })) {
    if (sameArticle(articles[i], articles[j])) { edges.push([i, j, 1]); continue; }
    let shared = 0;
    for (const t of vectors[i].keys()) if (vectors[j].has(t)) shared++;
    if (shared < 2) continue;
    const sim = cosine(vectors[i], vectors[j]) * timeFactor(Math.abs(times[i] - times[j]) / 3.6e6);
    if (sim >= edgeThreshold) edges.push([i, j, sim]);
  }
  edges.sort((a, b) => b[2] - a[2]);

  const parent = articles.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const centroid = new Map(vectors.map((v, i) => [i, new Map(v)]));
  const members = new Map(articles.map((_, i) => [i, [i]]));
  const timeSum = new Map(times.map((t, i) => [i, t]));
  const meanTime = (r) => timeSum.get(r) / members.get(r).length;

  // Liaison moyenne : similarité moyenne entre toutes les paires des deux groupes,
  // calculée via les sommes de vecteurs. Plus stricte que le cosinus des
  // centroïdes, elle empêche un sujet large (« Trump ») d'aspirer tout le reste.
  // L'écart entre les dates moyennes des deux groupes compte aussi, pour qu'une
  // histoire ne dérive pas de jour en jour, un article à la fois.
  const averageLink = (a, b) => (cosine(centroid.get(a), centroid.get(b)) / (members.get(a).length * members.get(b).length))
    * timeFactor(Math.abs(meanTime(a) - meanTime(b)) / 3.6e6);

  for (const [i, j, sim] of edges) {
    const a = find(i), b = find(j);
    if (a === b) continue;
    const small = members.get(a).length === 1 && members.get(b).length === 1;
    if (!small && averageLink(a, b) < mergeThreshold && sim < 0.6) continue;
    const [keep, drop] = members.get(a).length >= members.get(b).length ? [a, b] : [b, a];
    parent[drop] = keep;
    const ck = centroid.get(keep);
    for (const [t, v] of centroid.get(drop)) ck.set(t, (ck.get(t) || 0) + v);
    members.get(keep).push(...members.get(drop));
    timeSum.set(keep, timeSum.get(keep) + timeSum.get(drop));
    members.delete(drop);
    centroid.delete(drop);
  }
  return [...members.values()];
}

// ---------- Commun ----------

// meaning : un vecteur de sens par article (meaning.js), ou rien.
export function clusterArticles(articles, { meaning = null, thresholds = MODEL.thresholds, ...opts } = {}) {
  const vectors = buildVectors(articles);
  const groups = meaning ? groupByMeaning(articles, vectors, meaning, thresholds) : groupByWords(articles, vectors, opts);
  return groups.map((idx) => {
    const c = new Map();
    for (const i of idx) for (const [t, v] of vectors[i]) c.set(t, (c.get(t) || 0) + v);
    let norm = 0;
    for (const v of c.values()) norm += v * v;
    norm = Math.sqrt(norm) || 1;
    // Centralité : l'article le plus proche du centroïde représente l'histoire.
    const centrality = idx.map((i) => cosine(vectors[i], c) / norm);
    const keywords = [...c.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([t]) => t);
    return { members: idx, centrality, keywords };
  });
}
