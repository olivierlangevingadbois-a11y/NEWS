import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cutPolygon } from '../scripts/antimeridian.js';

const world = JSON.parse(fs.readFileSync(new URL('../public/geo/world.json', import.meta.url), 'utf8'));
const land = world.features.filter((f) => f.properties.kind === 'land').flatMap((f) => f.geometry.coordinates);

const inRing = ([x, y], ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
const onLand = (point) => land.some(([shell, ...holes]) => inRing(point, shell) && !holes.some((h) => inRing(point, h)));

test('fond de carte : aucun contour ne saute d’un bord à l’autre de la planète', () => {
  for (const polygon of land) for (const ring of polygon) {
    for (let i = 1; i < ring.length; i++) {
      const jump = Math.abs(ring[i][0] - ring[i - 1][0]);
      assert.ok(jump < 180 || Math.abs(ring[i][1]) === 90, `saut de ${jump}° à la latitude ${ring[i][1]}`);
    }
  }
});

test('fond de carte : les océans sont de l’eau, les continents de la terre', () => {
  for (const [name, point] of Object.entries({ 'Atlantique Nord': [-35, 52], 'Atlantique Sud': [-15, -30], Pacifique: [-150, 20], 'mer de Barents': [40, 74], Indien: [80, -20] })) assert.equal(onLand(point), false, name);
  for (const [name, point] of Object.entries({ Québec: [-72, 48], France: [2, 47], Sibérie: [100, 62], Tchoukotka: [-175, 66.5], Kamtchatka: [160, 56], Australie: [134, -25], Antarctique: [10, -80] })) assert.equal(onLand(point), true, name);
});

test('un polygone à cheval sur le 180e méridien est coupé en deux', () => {
  const parts = cutPolygon([[[170, 0], [-170, 0], [-170, 10], [170, 10], [170, 0]]]);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map(([r]) => [Math.min(...r.map((p) => p[0])), Math.max(...r.map((p) => p[0]))]), [[170, 180], [-180, -170]]);
  const plain = [[[0, 0], [10, 0], [10, 10], [0, 0]]];
  assert.deepEqual(cutPolygon(plain), [plain]);
});
