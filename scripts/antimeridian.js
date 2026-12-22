// Coupe les polygones qui franchissent le 180e méridien (Eurasie, Fidji,
// Antarctique). Sans cela, la carte relie 179° à −180° en traversant toute la
// planète, et peint l'Atlantique Nord comme une terre.

// Longitudes « déroulées » : plus de saut de 360° d'un point au suivant.
function unwrap(ring) {
  const out = [ring[0].slice()];
  for (const [lon, lat] of ring.slice(1)) {
    const prev = out.at(-1)[0];
    out.push([lon + 360 * Math.round((prev - lon) / 360), lat]);
  }
  return out;
}

// Garde la partie de l'anneau dont la longitude est entre min et max.
function clip(ring, min, max) {
  let pts = ring.slice(0, -1);
  for (const [limit, inside] of [[min, (p) => p[0] >= min], [max, (p) => p[0] <= max]]) {
    const next = [];
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length];
      if (inside(p)) next.push(p);
      if (inside(p) !== inside(q)) next.push([limit, p[1] + ((q[1] - p[1]) * (limit - p[0])) / (q[0] - p[0])]);
    });
    pts = next;
  }
  return pts.length < 3 ? null : [...pts, pts[0]];
}

export function cutPolygon(polygon) {
  const [outer, ...holes] = polygon.map(unwrap);
  // Un anneau qui fait le tour du pôle ne se referme pas : on le ferme par le pôle.
  const turn = outer.at(-1)[0] - outer[0][0];
  if (Math.abs(turn) > 180) {
    const pole = outer[0][1] < 0 ? -90 : 90;
    outer.push([outer.at(-1)[0], pole], [outer[0][0], pole], outer[0].slice());
  }
  const lons = outer.map((p) => p[0]);
  const first = Math.floor((Math.min(...lons) + 180) / 360), last = Math.ceil((Math.max(...lons) - 180) / 360);
  if (first === 0 && last === 0) return [[outer, ...holes]];
  const parts = [];
  for (let k = first; k <= last; k++) {
    const piece = (ring) => clip(ring, -180 + 360 * k, 180 + 360 * k)?.map(([lon, lat]) => [lon - 360 * k, lat]);
    const shell = piece(outer);
    if (shell) parts.push([shell, ...holes.map(piece).filter(Boolean)]);
  }
  return parts;
}

export function cutGeometry({ type, coordinates }) {
  const polygons = type === 'Polygon' ? [coordinates] : coordinates;
  return { type: 'MultiPolygon', coordinates: polygons.flatMap(cutPolygon) };
}
