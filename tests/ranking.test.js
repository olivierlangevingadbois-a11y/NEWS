import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clusterArticles } from '../src/pipeline/cluster.js';
import { buildStory } from '../src/pipeline/analyze.js';
import { articleMentions } from '../src/pipeline/places.js';
import { tagArticle } from '../src/pipeline/geo.js';

// Cas signalé : un cessez-le-feu annoncé trois jours plus tôt restait en tête,
// parce que les nouveaux articles sur l'Ukraine rejoignaient la même histoire.
const now = Date.parse('2026-10-12T22:00:00Z');
const sourcesById = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`s${i}`, {
  id: `s${i}`, country: i % 2 ? 'FR' : 'GB', bias: 0, fact: 'high', own: { type: 'private' }, paywall: 'free',
}]));
const article = (k, hoursAgo, title, description, lang = 'fr') => {
  const a = {
    sourceId: `s${k}`, title, description, lang, url: `https://e.x/${k}/${hoursAgo}/${title.length}`,
    published: new Date(now - hoursAgo * 3.6e6).toISOString(), image: null, feedRegion: 'world',
    tone: { level: 0 }, topics: [],
  };
  a.mentions = articleMentions(a);
  return a;
};
const ceasefire = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => article(k, 56 + k / 2,
  'Guerre en Ukraine : Trump annonce un cessez-le-feu énergétique entre Kyiv et Moscou',
  'Le président américain affirme que la Russie et l’Ukraine cesseront de frapper les infrastructures énergétiques.'));
const followUp = [8, 9, 10].map((k) => article(k, 1 + k / 10,
  'Guerre en Ukraine : la Russie frappe Kyiv malgré le cessez-le-feu énergétique annoncé par Trump',
  'Des missiles russes ont visé des centrales électriques ukrainiennes, selon Kyiv, qui accuse Moscou de violer la trêve.'));
const fresh = [0, 2, 4, 6].map((k) => article(k, 2 + k / 10,
  'Séisme au Panama : d’importants dégâts et des dizaines de blessés',
  'Un puissant tremblement de terre a frappé le Panama, endommageant routes et bâtiments.'));

function stories(articles) {
  const tags = articles.map((a) => tagArticle(a, sourcesById[a.sourceId]));
  return clusterArticles(articles).map((c) => buildStory(c, articles, sourcesById, tags, now)).sort((a, b) => b.score - a.score);
}

const otherEvent = [8, 9, 10].map((k) => article(k, 1 + k / 10,
  'Guerre en Ukraine : Zelensky limoge le chef de l’armée à Kyiv',
  'Le président ukrainien remplace le commandant en chef face à l’offensive russe dans l’est de l’Ukraine.'));
const ids = (list) => new Set(list.map((a) => a.url));

test('un autre événement sur le même sujet, trois jours plus tard, forme sa propre histoire', () => {
  const old = ids(ceasefire), other = ids(otherEvent);
  const withOld = stories([...ceasefire, ...otherEvent]).find((s) => s.articles.some((a) => old.has(a.url)));
  assert.ok(!withOld.articles.some((a) => other.has(a.url)), 'le nouvel événement a rejoint la vieille histoire');
});

test('une nouvelle du jour passe devant une histoire de plusieurs jours', () => {
  const old = ids(ceasefire);
  const ranked = stories([...ceasefire, ...followUp, ...fresh]);
  const at = ranked.findIndex((s) => s.articles.some((a) => old.has(a.url)));
  const quake = ranked.findIndex((s) => s.title.includes('Panama'));
  assert.ok(quake < at, `séisme ${quake + 1}e, cessez-le-feu ${at + 1}e`);
  // Si la suite du jour rejoint l'histoire, c'est elle qui donne le titre.
  if (ranked[at].sourceCount > ceasefire.length) assert.match(ranked[at].title, /malgré/);
});

test('le titre d’une histoire suivie sur deux jours montre son développement récent', () => {
  // Même événement, articles de la veille et du jour : un seul groupe, titre du jour.
  const day1 = [0, 1, 2, 3].map((k) => article(k, 20 + k / 2, 'Panama : un puissant séisme frappe le pays', 'Un séisme de magnitude 7 a secoué le Panama, des routes sont coupées.'));
  const day2 = [4, 5].map((k) => article(k, 1, 'Séisme au Panama : le bilan s’alourdit à 40 morts', 'Les secours du Panama poursuivent leurs recherches après le séisme.'));
  const [story] = stories([...day1, ...day2]);
  assert.equal(story.sourceCount, 6);
  assert.match(story.title, /bilan/);
});

// Cas signalé en décembre : « les nouvelles en haut sont vieilles, on ne voit pas
// les nouvelles de dernière heure ». Une nouvelle qui éclate n'a que quelques
// sources au début; elle doit passer devant la grosse histoire de la veille.
const yesterday = Array.from({ length: 30 }, (_, k) => article(k, 10 + k * 0.4,
  'Warren Buffett, géant de l’investissement et philanthrope, est mort à 96 ans',
  'Le milliardaire américain, patron de Berkshire Hathaway, est décédé à Omaha.'));
const breaking = [30, 31, 32, 33].map((k, i) => article(k, 0.2 + i * 0.25,
  'Explosion dans une raffinerie de Montréal-Est : plusieurs blessés',
  'Une forte explosion a secoué une raffinerie de Montréal-Est, les pompiers sont sur place.'));

test('une nouvelle de dernière heure passe devant la grosse histoire de la veille', () => {
  const ranked = stories([...yesterday, ...breaking]);
  const now1 = ranked.findIndex((s) => s.title.includes('raffinerie'));
  const old = ranked.findIndex((s) => s.title.includes('Buffett'));
  assert.equal(ranked[now1].sourceCount, 4);
  assert.equal(ranked[now1].recentSources, 4);
  assert.ok(now1 < old, `dernière heure ${now1 + 1}e, histoire de la veille ${old + 1}e`);
});

test('une grosse histoire du jour reste devant une nouvelle de dernière heure', () => {
  const today = Array.from({ length: 25 }, (_, k) => article(k, k * 0.25,
    'Budget fédéral : Ottawa annonce un déficit de 60 milliards',
    'Le gouvernement fédéral a déposé son budget, avec un déficit plus élevé que prévu.'));
  const ranked = stories([...today, ...breaking]);
  assert.match(ranked[0].title, /Budget/);
});

test('une histoire de deux jours cède sa place même si quelques médias y reviennent', () => {
  // Douze médias il y a 30 à 40 h, deux qui y reviennent dans l'heure : moins
  // qu'une histoire de ce matin couverte par huit médias.
  const old = [...Array.from({ length: 12 }, (_, k) => article(k, 30 + k * 0.8,
    'Inondations en Espagne : Valence sous les eaux',
    'Des pluies torrentielles ont inondé la région de Valence, en Espagne.')),
  ...[12, 13].map((k) => article(k, 0.5, 'Inondations en Espagne : Valence sous les eaux, le bilan', 'Des pluies torrentielles ont inondé la région de Valence, en Espagne.'))];
  const morning = Array.from({ length: 8 }, (_, k) => article(20 + k, 4 + k * 0.4,
    'Japon : la Banque du Japon relève ses taux pour la première fois depuis un an',
    'La banque centrale japonaise a relevé son taux directeur à Tokyo.'));
  const ranked = stories([...old, ...morning]);
  assert.match(ranked[0].title, /Japon/);
});

test('un article re-daté par son flux garde sa date d’origine', async () => {
  const { mergeArticles } = await import('../src/pipeline/merge.js');
  const opts = { now, windowHours: 72, sourcesById };
  const monday = new Date(now - 60 * 3.6e6).toISOString();
  const state = [{ sourceId: 's1', url: 'https://e.x/treve', title: 'Trump annonce une trêve', published: monday }];
  // Le flux republie le même article avec une date de ce soir et un titre retouché.
  const fetched = [{ sourceId: 's1', url: 'https://e.x/treve?utm_source=rss', title: 'Trump annonce une trêve, Zelensky dément', published: new Date(now - 3.6e6).toISOString() }];
  const { articles, redated } = mergeArticles(state, fetched, opts);
  assert.equal(articles.length, 1);
  assert.equal(articles[0].published, monday);
  assert.equal(articles[0].title, 'Trump annonce une trêve, Zelensky dément');
  assert.equal(redated, 1);
});
