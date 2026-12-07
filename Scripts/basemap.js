// ===== BACKGROUND MAP =====
// A bright, Google-Maps-like background from OpenFreeMap (free, no key needed).
// The credit line must stay visible.
const BASEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const BOUNDARY_CREDIT = 'Boundaries: NAMRIA, PSA, OCHA';
const OSM_CREDIT = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

const MAP_COLORS = {
  land: '#d9f5e3', forest: '#bfead0', town: '#f3f5f8', water: '#9dd7ea',
  road: '#a3b1cb', minorRoad: '#ffffff', outside: '#e6e9ed'
};

async function addBasemap(map) {
  try {
    if (!window.maplibregl || !L.maplibreGL) throw new Error('map library did not load');
    // Check first: a half-started layer would break the backup map.
    if (!document.createElement('canvas').getContext('webgl2')) throw new Error('this device has no WebGL');
    const res = await fetch(BASEMAP_STYLE_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`map style returned ${res.status}`);
    const layer = L.maplibreGL({ style: swpucStyle(await res.json()), interactive: false });
    layer.addTo(map);
    // The map service adds its own credit; this adds the one for the territory border.
    map.attributionControl.addAttribution(BOUNDARY_CREDIT);
  } catch (err) {
    console.warn('[Map] Using the backup background:', err.message);
    addBackupBasemap(map);
  }
}

// Plain OpenStreetMap pictures, with everything outside the territory darkened.
function addBackupBasemap(map) {
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: `${OSM_CREDIT} | ${BOUNDARY_CREDIT}`, maxZoom: 19
  }).addTo(map);
  const world = [[-85, -180], [-85, 180], [85, 180], [85, -180]];
  L.polygon([world, ...SWPUC_TERRITORY], {
    stroke: false, fillColor: '#0f172a', fillOpacity: 0.72, interactive: false
  }).addTo(map).bringToBack();
}

// Recolors the style, grays out land outside the territory, and keeps place names inside it.
function swpucStyle(style) {
  const c = MAP_COLORS;
  const rings = SWPUC_TERRITORY.map(ring => {
    const r = ring.map(([lat, lng]) => [lng, lat]);
    const [a, b] = [r[0], r[r.length - 1]];
    if (a[0] !== b[0] || a[1] !== b[1]) r.push(a);
    return r;
  });
  const territory = { type: 'MultiPolygon', coordinates: rings.map(r => [r]) };
  const world = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];
  style.sources.outside = {
    type: 'geojson',
    data: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [world, ...rings] } }
  };

  const skip = /^(natural_earth|park_outline|building-3d|landcover_sand|highway-shield|road_shield|poi_)/;
  const layers = style.layers.filter(l => !skip.test(l.id));

  layers.forEach(l => {
    const paint = l.paint = l.paint || {};
    if (l.id === 'background') paint['background-color'] = c.land;
    else if (l.id === 'water') paint['fill-color'] = c.water;
    else if (/^waterway_(tunnel|river|other)/.test(l.id)) paint['line-color'] = c.water;
    else if (l.id === 'park' || l.id === 'landcover_wood') {
      paint['fill-color'] = c.forest;
      paint['fill-opacity'] = 0.6;
      delete paint['fill-outline-color'];
    }
    else if (l.id === 'landcover_grass') paint['fill-color'] = c.land;
    else if (l.id === 'landuse_residential') paint['fill-color'] = c.town;
    else if (l.type === 'line' && /^(road|bridge|tunnel)_/.test(l.id) && !/rail|path/.test(l.id)) {
      const main = /motorway|trunk|secondary/.test(l.id);
      paint['line-color'] = main || /casing/.test(l.id) ? c.road : c.minorRoad;
    }
    else if (l.type === 'symbol' && l['source-layer'] !== 'water_name') {
      const inside = ['within', territory];
      l.filter = l.filter ? ['all', l.filter, inside] : inside;
    }
  });

  // Bottom to top: land and roads, the gray cover, sea and lakes, then bridges and names.
  const water = layers.find(l => l.id === 'water');
  const rest = layers.filter(l => l !== water);
  const at = rest.findIndex(l => l.id.startsWith('bridge_'));
  rest.splice(at, 0,
    { id: 'outside', type: 'fill', source: 'outside', paint: { 'fill-color': c.outside } },
    water
  );
  style.layers = rest;
  return style;
}
