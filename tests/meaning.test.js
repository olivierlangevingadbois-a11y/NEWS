import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { averageLinkage, buildVectors, candidatePairs, clusterArticles, pairFeatures } from '../src/pipeline/cluster.js';
import { calmTitle, embedArticles, modelReady, pack, readCache, writeCache, DIM } from '../src/pipeline/meaning.js';
import { articleMentions } from '../src/pipeline/places.js';
import { demoArticles, mixupArticles, VECTORS } from './helpers.js';

const MODELS = fileURLToPath(new URL('../models', import.meta.url));
const noModel = async () => { throw new Error('vecteurs de test périmés : npm run test-vectors'); };

const articles = [...demoArticles(), ...mixupArticles()];
const { vectors } = await embedArticles(articles, { cache: readCache(VECTORS), encoder: noModel });
const clusters = clusterArticles(articles, { meaning: vectors });
const groupOf = (needle) => {
  const i = articles.findIndex((a) => a.title.includes(needle));
  assert.ok(i >= 0, `article de test introuvable : ${needle}`);
  return clusters.findIndex((c) => c.members.includes(i));
};
const together = (a, b) => assert.equal(groupOf(a), groupOf(b), `« ${a} » et « ${b} » devraient être ensemble`);
const apart = (a, b) => assert.notEqual(groupOf(a), groupOf(b), `« ${a} » et « ${b} » ne devraient pas être ensemble`);

test('un mot commun ne suffit pas à réunir deux nouvelles', () => {
  apart('Black Hawk helicopters', 'Hawk vs. hawk');
  apart('Two polar bears killed', 'Bills Mafia');
  apart('Luis Enrique', 'Luis Machado');
});

test('des séismes différents restent des histoires différentes', () => {
  apart('Séisme de magnitude 7,1 au Japon', 'séisme de magnitude 4 ressenti près de Pau');
  apart('Tsunami warning issued', 'hits eastern Turkey');
  apart('Tsunami warning issued', 'northern Chile');
  apart('hits eastern Turkey', 'northern Chile');
});

test('les articles français et anglais sur le même événement se rejoignent', () => {
  together('approves sale of 16 Black Hawk', 'Washington approuve la vente');
  together('Two polar bears killed', 'deux ours polaires abattus');
  together('Drame migratoire à Lampedusa', 'shipwreck off Italy');
  together('hits eastern Turkey', "l'est de la Turquie");
});

test('aucune histoire ne contient deux événements, et presque aucune n’est coupée', () => {
  for (const c of clusters) {
    const found = new Set(c.members.map((i) => articles[i].story));
    assert.equal(found.size, 1, `mélange : ${c.members.map((i) => articles[i].title).join(' | ')}`);
  }
  const events = new Set(articles.map((a) => a.story)).size;
  assert.ok(clusters.length <= events + 1, `${clusters.length} histoires pour ${events} événements`);
});

test('même lieu et même sens : comparés même sans aucun mot commun', () => {
  const make = (title, lang) => ({ title, description: '', lang, sourceId: lang + title.length, published: '2026-09-30T10:00:00Z', mentions: articleMentions({ title, description: '', lang }) });
  const list = [make('Deux ours polaires abattus en Islande', 'fr'), make('Stray animals shot dead near Reykjavik', 'en'), make('Une chorale fête ses cent ans à Lyon', 'fr'), make('Stray animals rescued from flooded barn', 'en')];
  const same = Int8Array.from({ length: DIM }, (_, k) => (k % 2 ? 90 : -90)), other = Int8Array.from({ length: DIM }, (_, k) => (k % 3 ? 90 : -90));
  const pairs = (v) => [...candidatePairs(list, buildVectors(list), v)].map(([i, j]) => `${i}-${j}`);
  assert.ok(pairs([same, same, other, other]).includes('0-1'), 'même pays, même sens');
  assert.ok(!pairs([same, other, same, other]).includes('0-1'), 'même pays, sens différent');
  assert.ok(!pairs([same, other, other, same]).includes('0-3'), 'même sens, mais aucun lieu commun');
});

test('deux nouvelles semblables dans des pays différents sont moins proches', () => {
  const base = { words: 0.3, meaning: 0.6, distinctive: 3, gapDays: 0, otherLang: false };
  const { weights } = JSON.parse(fs.readFileSync(new URL('../config/cluster-model.json', import.meta.url), 'utf8'));
  const score = (f) => pairFeatures(f).reduce((sum, x, k) => sum + x * weights[k], 0);
  assert.equal(pairFeatures(base).length, weights.length);
  assert.ok(score({ ...base, otherCountry: true, otherPlace: true }) < score(base));
  assert.ok(score({ ...base, samePlace: true }) > score(base));
});

test('liaison moyenne : un intrus lié à un seul article n’entre pas dans le groupe', () => {
  const settings = { group: 0.4, pair: 0.65 };
  const trio = [[0, 1, 0.9], [0, 2, 0.9], [1, 2, 0.9]];
  assert.deepEqual(averageLinkage(4, [...trio, [2, 3, 0.8]], settings).map((g) => g.length).sort(), [1, 3]);
  assert.deepEqual(averageLinkage(4, [...trio, [0, 3, 0.6], [1, 3, 0.6], [2, 3, 0.6]], settings).map((g) => g.length), [4]);
  // Deux articles seuls demandent un lien plus sûr qu'un groupe déjà formé.
  assert.equal(averageLinkage(2, [[0, 1, 0.6]], settings).length, 2);
  assert.equal(averageLinkage(2, [[0, 1, 0.7]], settings).length, 1);
  assert.deepEqual(averageLinkage(3, [], settings), [[0], [1], [2]]);
});

test('titres : étiquettes et majuscules criées retirées, sigles et noms gardés', () => {
  assert.equal(calmTitle('EN DIRECT – Mobilisation à Paris contre le budget'), 'Mobilisation à Paris contre le budget');
  assert.equal(calmTitle('[VIDÉO] Un incendie éclate à Laval'), 'Un incendie éclate à Laval');
  assert.equal(calmTitle('DÉBAT DES CHEFS : Duhaime crée la surprise'), 'Débat des chefs : Duhaime crée la surprise');
  assert.equal(calmTitle("L'OTAN et le SPVM signent un accord"), "L'OTAN et le SPVM signent un accord");
  assert.equal(calmTitle('Live Nation sued over ticket prices'), 'Live Nation sued over ticket prices');
  assert.equal(calmTitle('Direct-to-consumer brand closes stores'), 'Direct-to-consumer brand closes stores');
});

test('seuls les nouveaux articles passent dans le modèle, et les disparus quittent le cache', async () => {
  const seen = [];
  const encoder = async (texts) => { seen.push(...texts); return texts.map((t) => Float32Array.from({ length: DIM }, (_, k) => Math.sin(t.length + k))); };
  const [a, b, c] = articles;
  const first = await embedArticles([a, b], { encoder });
  assert.equal(first.computed, 2);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prisme-'));
  try {
    writeCache(dir, first.cache);
    const cache = readCache(dir);
    assert.equal(cache.size, 2);
    const second = await embedArticles([b, c], { cache, encoder });
    assert.equal(second.computed, 1);
    assert.equal(seen.length, 3);
    assert.deepEqual(second.vectors[0], first.vectors[1]);
    assert.equal(second.cache.size, 2);
    // Un cache tronqué est ignoré au lieu de donner des vecteurs décalés.
    fs.truncateSync(path.join(dir, 'meaning.bin'), DIM);
    assert.equal(readCache(dir).size, 0);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
  assert.equal(readCache(path.join(dir, 'absent')).size, 0);
});

test('vecteurs compacts : proportions conservées, vecteur nul accepté', () => {
  assert.deepEqual([...pack([0.5, -1, 0])], [64, -127, 0]);
  assert.deepEqual([...pack([0, 0])], [0, 0]);
});

test('le modèle téléchargé redonne les vecteurs de référence', { skip: !modelReady(MODELS) && 'modèle absent (npm run model)' }, async () => {
  const sample = articles.slice(-19);
  const fresh = await embedArticles(sample, { modelDir: MODELS });
  fresh.vectors.forEach((v, i) => {
    const ref = vectors[articles.length - 19 + i];
    let dot = 0, n1 = 0, n2 = 0;
    for (let k = 0; k < DIM; k++) { dot += v[k] * ref[k]; n1 += v[k] ** 2; n2 += ref[k] ** 2; }
    assert.ok(dot / Math.sqrt(n1 * n2) > 0.95, sample[i].title);
  });
});
