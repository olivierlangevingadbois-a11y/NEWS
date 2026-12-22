import { test } from 'node:test';
import assert from 'node:assert/strict';
import { articleMentions, locateStory } from '../src/pipeline/places.js';

const where = (title, description = '', lang = 'fr') => locateStory([articleMentions({ title, description, lang })]).place;

test('« à Québec » est la ville, « du Québec » la province', () => {
  assert.equal(where('Incendie majeur à Québec : 200 évacués').kind, 'city');
  assert.equal(where('Le gouvernement du Québec annonce des compressions').kind, 'admin');
  assert.equal(where('Quebec City mayor unveils tramway plan', '', 'en').kind, 'city');
});

test('le contexte lève les ambiguïtés', () => {
  assert.equal(where('London, Ontario police investigate shooting', '', 'en').country, 'CA');
  assert.equal(where('London mayor announces congestion charge', '', 'en').country, 'GB');
  assert.equal(where('Georgia voters head to the polls in Atlanta', '', 'en').name, 'Atlanta');
  assert.equal(where('Georgia election results contested', 'Tbilisi protests continue', 'en').name, 'Tbilisi');
});

test("le sens d'un nom dépend de la langue : Mexico", () => {
  assert.equal(where('Séisme à Mexico : des dizaines de morts').kind, 'city');
  assert.equal(where('Mexico hit by new US tariffs', '', 'en').kind, 'country');
});

test('les faux amis et les personnes ne sont pas des lieux', () => {
  assert.equal(where('Charlotte Cardin lance un nouvel album'), null);
  assert.equal(where('Trump says the deal is good for us', '', 'en'), null);
  assert.equal(where('Nice weather expected this weekend in Toronto', '', 'en').name, 'Toronto');
  assert.equal(where('Lewis Hamilton wins in Montreal', '', 'en').name, 'Montréal');
  assert.equal(where('Débat : St-Pierre Plamondon attaque la CAQ', 'Le chef péquiste était à Montréal.').name, 'Montréal');
});

test('le lieu le plus précis l’emporte sur son pays', () => {
  const place = locateStory([
    articleMentions({ title: 'Tarifs sur l’aluminium : inquiétude au Saguenay', description: 'Les alumineries canadiennes craignent des mises à pied.', lang: 'fr' }),
    articleMentions({ title: 'Canadian aluminum smelters brace for tariffs', description: 'Plants in Saguenay could cut jobs.', lang: 'en' }),
  ]).place;
  assert.equal(place.name, 'Saguenay');
});

test('une histoire sans lieu reste hors du globe', () => {
  assert.equal(where('Nvidia dévoile sa nouvelle puce pour l’intelligence artificielle'), null);
});

test('une ville citée l’emporte sur son pays, même rarement citée', () => {
  const place = locateStory([
    articleMentions({ title: 'Le Japon frappé par un fort séisme', description: 'Les dégâts sont importants à Sendai.', lang: 'fr' }),
    articleMentions({ title: 'Strong earthquake shakes Japan', description: 'Tsunami warning issued for the coast.', lang: 'en' }),
    articleMentions({ title: 'Japon : alerte au tsunami levée', description: 'Les autorités font le bilan.', lang: 'fr' }),
  ]).place;
  assert.equal(place.name, 'Sendai');
  assert.equal(place.anchor, undefined);
});

test('sans ville citée : capitale du pays ou de la province, ville principale de la région', () => {
  const japan = where('Le Japon frappé par un fort séisme');
  assert.equal(japan.name, 'Japon');
  assert.equal(japan.anchor, 'Tokyo');
  assert.ok(Math.abs(japan.lat - 35.69) < 0.1 && Math.abs(japan.lon - 139.69) < 0.1);
  assert.equal(where('Le Canada impose de nouveaux tarifs').anchor, 'Ottawa');
  const quebec = where('Le gouvernement du Québec annonce des compressions');
  assert.equal(quebec.kind, 'admin');
  assert.equal(quebec.anchor, 'Québec');
  assert.equal(where('Feux de forêt en Gaspésie').anchor, 'Gaspé');
});

test('on descend du plus vaste au plus précis : région, pays, ville', () => {
  const iran = where('Tensions au Moyen-Orient', "L'Iran menace de fermer le détroit.");
  assert.equal(iran.name, 'Iran');
  assert.equal(iran.anchor, 'Téhéran');
  assert.equal(where('Feux de forêt au Québec', 'Des évacuations à Sept-Îles, sur la Côte-Nord.').name, 'Sept-Îles');
  // Une mer reste à sa place.
  const sea = where('Collision en mer de Chine méridionale');
  assert.equal(sea.anchor, undefined);
  assert.equal(sea.lat, 12);
});

test('un nom de personne ou d’organisme n’est pas une ville', () => {
  assert.equal(where('Rep. Ro Khanna joins the race for governor', '', 'en'), null);
  // « Khanna » seul dans le titre, mais nommé au complet dans le chapeau.
  assert.equal(where('Khanna joins the race', 'Rep. Ro Khanna announced his bid on Monday.', 'en'), null);
  assert.equal(where('Andrew Mountbatten-Windsor testifies at trial', '', 'en'), null);
  assert.equal(where('Nancy Keck found safe after two weeks', '', 'en'), null);
  assert.equal(where('Man critically injured in alleged attack', '', 'en'), null);
  assert.equal(where('Ginette Reno en deuil d’un ami'), null);
  assert.equal(where('Il gagne la Coupe Stanley et prend sa retraite'), null);
  assert.equal(where('Un incendie éclate à Nancy').name, 'Nancy');
  assert.equal(where('Les Oilers d’Edmonton gagnent encore').name, 'Edmonton');
  assert.equal(where('Derniers préparatifs pour le Grand Montréal').name, 'Montréal');
});

test('le nom d’un journal n’est pas le lieu de la nouvelle', () => {
  assert.equal(where('Serbia factory blast was sabotage, New York Times reports', '', 'en').country, 'RS');
  assert.equal(where('Le Washington Post supprime 300 postes'), null);
});

test('« Buffalo, New York » : l’État, pas la ville de New York', () => {
  assert.equal(where('Gunman convicted of hate crimes', 'He killed 10 people in Buffalo, New York.', 'en').name, 'Buffalo');
  assert.equal(where('Storm buries upstate New York towns', '', 'en').kind, 'admin');
  assert.equal(where('Transit strike looms in New York', '', 'en').kind, 'city');
});

test('« en français » est une langue, pas la France', () => {
  assert.equal(where('Fédéral : les dossiers traités plus lentement en français qu’en anglais'), null);
});

test('sigles et abréviations exacts seulement', () => {
  assert.equal(where('U.S. approves new arms package', '', 'en').country, 'US');
  assert.equal(where('Woman killed in Wainwright, Alta., police say', '', 'en').name, 'Wainwright');
  assert.equal(where('Wainwright scores twice in comeback win', '', 'en'), null);
  assert.equal(where('Sous la pluie d’Alta Badia, Braathen s’impose'), null);
  assert.equal(where('Incendie dans le détroit d’Ormuz').name, "détroit d'Ormuz");
});

test('villes françaises et petites villes du Québec', () => {
  assert.equal(where('Un séisme ressenti près de Pau').name, 'Pau');
  assert.equal(where('Course-poursuite à La Pocatière').name, 'La Pocatière');
  assert.equal(where('Match à Brest ce samedi').country, 'FR');
  assert.equal(where('Émeutes en Seine-Saint-Denis').country, 'FR');
});
