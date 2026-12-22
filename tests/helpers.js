import fs from 'node:fs';
import { detectLanguage } from '../src/pipeline/text.js';
import { articleMentions } from '../src/pipeline/places.js';

const read = (file) => JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
const langs = Object.fromEntries(read('../config/sources.json').sources.map((s) => [s.id, s.lang]));
const NOW = Date.parse('2026-09-30T12:00:00Z');

export const VECTORS = new URL('./fixtures/meaning/', import.meta.url).pathname;

const load = (file) => read(file).articles.map((a, i) => ({
  sourceId: a.s,
  title: a.t,
  description: a.d,
  story: a.story,
  url: `${file}#${i}`,
  lang: detectLanguage(`${a.t} ${a.d}`) || langs[a.s] || 'fr',
  published: new Date(NOW - a.h * 3.6e6).toISOString(),
})).map((a) => ({ ...a, mentions: articleMentions(a) }));

// Articles de la démo, puis articles calqués sur de vrais mélanges.
export const demoArticles = () => load('./fixtures/articles.json');
export const mixupArticles = () => load('./fixtures/mixups.json');
