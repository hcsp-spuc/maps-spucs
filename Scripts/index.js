// ============================================================
// CHURCH DASHBOARD MAP — script.js
// Supports two view modes: District and Church
// Data source: Supabase (read-only via anon public key)
// ============================================================

// ===== ENDPOINTS =====
const ENDPOINTS = {
  district: `${SUPABASE_URL}/rest/v1/districts?select=id,mission_id,name,leader_name,address,contact,latitude,longitude,profile_photo_url,churches(count)`,
  // * so the map keeps working whether or not the treasurer_name column has been added
  church:   `${SUPABASE_URL}/rest/v1/churches?select=*,districts(name,mission_id)&latitude=not.is.null&longitude=not.is.null`,
  missions: `${SUPABASE_URL}/rest/v1/missions?select=id,code,name`
};

// ===== STATE =====
let map, clusterGroup;
let districtGroup;                 // pins of one opened district, never grouped into number bubbles
let explodeRun     = 0;           // goes up to cancel a district animation that is still running
let viewBeforeExplode = null;     // where the map was, to return to when going back to District
let activeMarkerId = null;
let currentView    = 'district';
let activeMission  = null;        // null = All
let ALL_DATA       = [];
let filteredData   = [];
let refreshTimer   = null;
let MISSIONS       = [];          // [{id, code, name}]
let DISTRICT_MAP   = {};          // district_id → mission_id (for church view)
const TITHES_YEARS = [2026, 2025];
// Shown for any church or district with no photo, or whose photo fails to load.
const DEFAULT_PHOTO = 'assets/logo/default-photo.png';
const PHOTO_FALLBACK = `onerror="this.onerror=null;this.src='${DEFAULT_PHOTO}'"`;

// ===== SUPABASE FETCH =====
async function fetchFromSupabase(view) {
  const path = ENDPOINTS[view].replace(`${SUPABASE_URL}/rest/v1/`, '');
  console.log(`[Fetch] ${view}`);
  const rows = [];
  const PAGE = 1000;   // Supabase returns at most 1000 rows at a time
  for (;;) {
    const page = await supabaseFetch(`${path}&order=id&limit=${PAGE}&offset=${rows.length}`);
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  console.log(`[Data] ${view} rows received:`, rows.length);
  return rows;
}

// ===== NORMALIZE — DISTRICT ROW =====
function normalizeDistrict(row) {
  const lat = parseFloat(row.latitude);
  const lng = parseFloat(row.longitude);
  if (isNaN(lat) || isNaN(lng)) {
    console.warn(`[Skip] District "${row.name}" (id:${row.id}) has invalid coordinates:`, row.latitude, row.longitude);
  }
  const assignedChurches = Array.isArray(row.churches) && row.churches[0]
    ? row.churches[0].count : 0;
  return {
    type:         'district',
    id:           row.id,
    mission_id:   row.mission_id        || null,
    pastor:       row.leader_name       || '—',
    name:         row.name              || '—',
    district:     row.name              || '—',
    address:      row.address           || '—',
    contact:      row.contact           || '—',
    lat, lng,
    pastor_image: row.profile_photo_url || DEFAULT_PHOTO,
    members:      assignedChurches,
    tithes:       0,
    sheets_url:   '#',
    updated:      '—'
  };
}

// ===== NORMALIZE — CHURCH ROW =====
// Actual columns: id, district_id, name, address, latitude, longitude
// districts(name, mission_id) embedded via FK
function normalizeChurch(row) {
  const lat = parseFloat(row.latitude);
  const lng = parseFloat(row.longitude);
  if (isNaN(lat) || isNaN(lng)) {
    console.warn(`[Skip] Church "${row.name}" (id:${row.id}) missing coordinates:`, row.latitude, row.longitude);
  }
  const districtName = row.districts?.name       || (row.district_id ? `District #${row.district_id}` : '—');
  const missionId    = row.districts?.mission_id || null;
  console.log(`[normalizeChurch] id:${row.id} | name:${row.name} | lat:${lat} | lng:${lng} | district:${districtName}`);
  return {
    type:         'church',
    id:           row.id,
    mission_id:   missionId,
    pastor:       '—',          // churches table has no pastor column yet
    name:         row.name    || '—',
    treasurer:    row.treasurer_name || '—',
    district:     districtName,
    address:      row.address || '—',
    contact:      '—',
    lat, lng,
    pastor_image: row.profile_photo_url || DEFAULT_PHOTO,
    members:      null,
    tithes:       null,
    sheets_url:   '#',
    updated:      '—'
  };
}

// ===== VIEW TOGGLE =====
function setupViewToggle() {
  document.querySelectorAll('.view-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (btn.dataset.view === currentView) return;
      explodeRun++;
      setView(btn.dataset.view);
      document.getElementById('district-filter').value = '';
      resetSidebar();
      if (viewBeforeExplode) {
        map.closePopup();
        map.flyTo(viewBeforeExplode.center, viewBeforeExplode.zoom, { duration: 0.8 });
        viewBeforeExplode = null;
      }
      await loadData();
    });
  });
}

function setView(view) {
  currentView    = view;
  activeMarkerId = null;
  document.querySelectorAll('.view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
}

// ===== RESET SIDEBAR PLACEHOLDER =====
function resetSidebar() {
  document.getElementById('church-detail').innerHTML = `
    <div class="detail-placeholder">
      <i class="fas fa-map-marker-alt"></i>
      <p>Click a marker on the map to view details</p>
    </div>`;
}

// ===== INIT =====
document.addEventListener('DOMContentLoaded', async () => {
  initMap();
  setupSearch();
  setupMobileToggle();
  setupViewToggle();
  await fetchMissions();   // load missions first so buttons are ready
  await loadData();
  setupChurchesModal();
  setupTithesModal();
});

// ===== FETCH & BUILD MISSION BUTTONS =====
async function fetchMissions() {
  try {
    MISSIONS = await supabaseFetch('missions?select=id,code,name');
    console.log('[Missions]', MISSIONS);
  } catch (err) {
    // Non-fatal: fall back to hardcoded codes if missions table unavailable
    console.warn('[Missions] Could not fetch, using fallback:', err.message);
    MISSIONS = [
      { id: 1, code: 'NCMC', name: 'NCMC' },
      { id: 2, code: 'CMM',  name: 'CMM'  },
      { id: 3, code: 'NMM',  name: 'NMM'  },
      { id: 4, code: 'WMC',  name: 'WMC'  },
      { id: 5, code: 'ZPM',  name: 'ZPM'  }
    ];
  }
  buildMissionButtons();
}

function buildMissionButtons() {
  const container = document.getElementById('mission-filter');
  container.innerHTML = '';

  // ALL button
  const allBtn = document.createElement('button');
  allBtn.className    = 'mission-btn active';
  allBtn.dataset.id   = '';
  allBtn.textContent  = 'ALL';
  container.appendChild(allBtn);

  // One button per mission
  MISSIONS.forEach(m => {
    const btn = document.createElement('button');
    btn.className   = 'mission-btn';
    btn.dataset.id  = m.id;
    btn.textContent = m.code || m.name;
    container.appendChild(btn);
  });

  // Event delegation on container
  container.addEventListener('click', e => {
    const btn = e.target.closest('.mission-btn');
    if (!btn) return;
    container.querySelectorAll('.mission-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activeMission  = btn.dataset.id ? Number(btn.dataset.id) : null;
    activeMarkerId = null;
    applyFilters();
  });
}

// ===== BUILD DISTRICT LOOKUP (for church view mission filtering) =====
async function buildDistrictMap() {
  try {
    const rows = await supabaseFetch('districts?select=id,mission_id');
    DISTRICT_MAP = {};
    rows.forEach(r => { DISTRICT_MAP[r.id] = r.mission_id; });
    console.log('[DistrictMap]', DISTRICT_MAP);
  } catch (err) {
    console.warn('[DistrictMap] Could not build:', err.message);
  }
}

// ===== LOAD & RENDER =====
// Rows of one view that have a place on the map.
async function fetchLocated(view) {
  const rows = await fetchFromSupabase(view);
  const data = rows.map(view === 'district' ? normalizeDistrict : normalizeChurch)
    .filter(r => !isNaN(r.lat) && !isNaN(r.lng));
  console.log(`[loadData] view:${view} | fetched:${rows.length} | valid:${data.length}`);
  return data;
}

async function loadData() {
  clearInterval(refreshTimer);
  refreshTimer = setInterval(loadData, 60_000);

  try {
    showLoading(true);
    const view = currentView;
    const data = await fetchLocated(view);
    if (view !== currentView) return;   // the tab changed while loading
    ALL_DATA = data;
    populateDistricts();
    filteredData = filterData();   // keep the chosen mission, district and search on refresh
    renderStats(filteredData);
    renderMarkers(filteredData);
    renderRecentUpdates(ALL_DATA);
  } catch (err) {
    console.error('[loadData] Error:', err.message);
    showError(`Could not load map data. Open browser console (F12) for details.`);
  } finally {
    showLoading(false);
  }
}

// ===== MAP INIT =====
function initMap() {
  map = L.map('map', {
    center: [7.1907, 125.4553],
    zoom: 7,
    maxZoom: 19,
    zoomControl: false
  });

  showTerritory();
  addBasemap(map);

  L.control.zoom({ position: 'bottomright' }).addTo(map);

  clusterGroup = L.markerClusterGroup({
    showCoverageOnHover: false,
    maxClusterRadius: 60
  });
  map.addLayer(clusterGroup);
  districtGroup = L.layerGroup().addTo(map);
}

// ===== SwPUC TERRITORY =====
// Outlines the territory and keeps the map on it (basemap.js grays out the rest).
function showTerritory() {
  const outline = L.polygon(SWPUC_TERRITORY.map(ring => [ring]), {
    color: '#f5a623', weight: 2, fill: false, interactive: false
  }).addTo(map);

  const bounds = outline.getBounds();
  map.setMaxBounds(bounds.pad(0.35));
  map.options.maxBoundsViscosity = 0.8;
  const limitZoomOut = () => map.setMinZoom(Math.max(5, map.getBoundsZoom(bounds)));
  map.fitBounds(bounds, { animate: false });
  limitZoomOut();
  map.on('resize', limitZoomOut);
}

// ===== MARKER ICON =====
function createMarkerIcon(isActive = false, photo = null) {
  const imgContent = photo
    ? `<img src="${photo}" alt="photo" ${PHOTO_FALLBACK} />` // Use profile photo if available
    : `<i class="fas fa-${currentView === 'district' ? 'map' : 'church'}"></i>`;

  return L.divIcon({
    className: '',
    html: `
      <div class="pastor-pin ${isActive ? 'active' : ''}">
        <div class="pastor-pin__photo">${imgContent}</div>
        <div class="pastor-pin__tail"></div>
      </div>`,
    iconSize:    [48, 58],
    iconAnchor:  [24, 58],
    popupAnchor: [0, -62],
    tooltipAnchor: [26, -34]
  });
}

// ===== HOVER CARD =====
// Small details shown while the mouse is over a pin. Phones have no hover, so they skip it.
const canHover = () => window.matchMedia('(hover: hover)').matches;

function hoverCard(item) {
  const card = document.createElement('div');
  const line = (cls, icon, text) => {
    if (!text || text === '—') return;
    const el = document.createElement('div');
    el.className = cls;
    if (icon) {
      const i = document.createElement('i');
      i.className = `fas fa-${icon}`;
      el.append(i);
    }
    el.append(text);
    card.append(el);
  };

  if (item.type === 'district') {
    line('popup-title', '', item.pastor === '—' ? item.name : item.pastor);
    if (item.pastor !== '—') line('popup-sub', 'map', item.name);
    const n = Number(item.members);
    line('popup-sub', 'church', `${n} ${n === 1 ? 'church' : 'churches'}`);
  } else {
    line('popup-title', '', item.name);
    line('popup-sub', 'map', item.district);
    line('popup-sub', 'user', item.treasurer === '—' ? '' : `Treasurer: ${item.treasurer}`);
  }
  return card;
}

// ===== RENDER MARKERS =====
function renderMarkers(data) {
  clusterGroup.clearLayers();
  districtGroup.clearLayers();
  const oneDistrict = currentView === 'church' && document.getElementById('district-filter').value;
  const group = oneDistrict ? districtGroup : clusterGroup;

  data.forEach(item => {
    const marker = L.marker([item.lat, item.lng], {
      icon: createMarkerIcon(item.id === activeMarkerId, item.pastor_image)
    });

    marker.bindPopup(
      currentView === 'church'
        ? `
          <div class="popup-title">${item.name}</div>
          <div class="popup-sub"><i class="fas fa-map-pin" style="margin-right:4px"></i>${item.address}</div>
          <div class="popup-sub"><i class="fas fa-map" style="margin-right:4px"></i>${item.district}</div>`
        : `
          <div class="popup-title">${item.name}</div>
          <div class="popup-sub"><i class="fas fa-user" style="margin-right:4px"></i>${item.pastor}</div>
          <div class="popup-sub"><i class="fas fa-map-pin" style="margin-right:4px"></i>${item.district}</div>`,
      { maxWidth: 220 }
    );

    if (canHover()) {
      marker.bindTooltip(hoverCard(item), { className: 'hover-card', direction: 'auto', opacity: 1 });
      marker.on('popupopen tooltipopen', () => { if (marker.isPopupOpen()) marker.closeTooltip(); });   // never both
    }

    marker.on('click', () => {
      if (item.type === 'district') { explodeDistrict(item, marker); return; }
      activeMarkerId = item.id;
      updateSidebar(item);
      renderMarkers(data);
      map.flyTo([item.lat, item.lng], 14, { duration: 0.8 });
    });

    group.addLayer(marker);
  });
}

// ===== DISTRICT → CHURCHES =====
// Clicking a district opens the Church tab and bursts its churches out of the district's pin.
async function explodeDistrict(item, marker) {
  const run = ++explodeRun;
  clearInterval(refreshTimer);   // start the minute again, so a refresh does not cover the animation
  refreshTimer = setInterval(loadData, 60_000);
  updateSidebar(item, false);
  const origin = L.latLng(item.lat, item.lng);
  shockwave(origin);

  let churches;
  try {
    churches = await fetchLocated('church');
  } catch (err) {
    console.error('[explodeDistrict] Error:', err.message);
    if (run === explodeRun) {
      marker.setPopupContent('<div class="popup-title">Could not load the churches. Please try again.</div>').openPopup();
    }
    return;
  }
  if (run !== explodeRun) return;

  const own = churches.filter(c => c.district === item.district);
  if (!own.length) {
    marker.setPopupContent(`
      <div class="popup-title">${item.name}</div>
      <div class="popup-sub">None of its churches have a map location yet.</div>`).openPopup();
    return;
  }

  // Switch to the Church tab, showing only this district
  map.closePopup();
  viewBeforeExplode = { center: map.getCenter(), zoom: map.getZoom() };
  setView('church');
  ALL_DATA = churches;
  document.getElementById('search-input').value = '';
  populateDistricts();
  document.getElementById('district-filter').value = item.district;
  filteredData = filterData();
  renderStats(filteredData);
  renderRecentUpdates(filteredData);

  // Keep only the district's pin while the map moves, then burst
  clusterGroup.clearLayers();
  districtGroup.clearLayers();
  L.marker(origin, { icon: createMarkerIcon(true, item.pastor_image), interactive: false }).addTo(districtGroup);
  const bounds = L.latLngBounds([origin, ...own.map(c => [c.lat, c.lng])]);
  await new Promise(done => {
    map.stop();                  // end any movement from the click, so only this one is waited for
    map.once('moveend', done);
    setTimeout(done, 2500);      // in case the map never reports that it stopped
    map.flyToBounds(bounds, { paddingTopLeft: [60, 120], paddingBottomRight: [60, 50], maxZoom: 15, duration: 0.8 });
  });
  if (run !== explodeRun) return;

  renderMarkers(filteredData);
  burstFrom(origin);
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Each pin flies from the district's spot to its own, one shortly after another.
function burstFrom(origin) {
  if (reducedMotion()) return;
  shockwave(origin);
  const from = map.latLngToLayerPoint(origin);
  let i = 0;
  districtGroup.eachLayer(m => {
    const pin = m.getElement()?.querySelector('.pastor-pin');
    if (!pin) return;
    const d = from.subtract(map.latLngToLayerPoint(m.getLatLng()));
    pin.animate([
      { transform: `translate(${d.x}px, ${d.y}px) scale(0.2)`, opacity: 0 },
      { opacity: 1, offset: 0.25 },
      { transform: 'translate(0, 0) scale(1)', opacity: 1 }
    ], { duration: 750, delay: i++ * 45, easing: 'cubic-bezier(0.2, 1.35, 0.4, 1)', fill: 'backwards' });
  });
}

// A ring that spreads out from a point on the map.
function shockwave(latlng) {
  if (reducedMotion()) return;
  const ring = L.marker(latlng, {
    interactive: false, keyboard: false, zIndexOffset: -1000,
    icon: L.divIcon({ className: '', html: '<div class="shockwave"></div>', iconSize: [0, 0] })
  }).addTo(map);
  setTimeout(() => ring.remove(), 800);
}

// ===== TITHES FETCH & CALCULATION =====
async function getTithesFilter(item) {
  if (item.type === 'district') {
    const churches = await supabaseFetch(`churches?select=id&district_id=eq.${item.id}`);
    if (!churches.length) return null;
    return `church_id=in.(${churches.map(c => c.id).join(',')})`;
  }
  return `church_id=eq.${item.id}`;
}

async function fetchFinanceTotal(table, baseFilter, year) {
  if (!baseFilter) return 0;
  const filter = `${baseFilter}&year=eq.${year}`;
  let total = 0, offset = 0;
  const PAGE = 1000;
  while (true) {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/${table}?select=amount&${filter}&limit=${PAGE}&offset=${offset}`,
      { headers: SUPABASE_HEADERS }
    );
    if (!res.ok) throw new Error(`${table} fetch ${res.status}`);
    const rows = await res.json();
    rows.forEach(r => { total += Number(r.amount || 0); });
    if (rows.length < PAGE) break;
    offset += PAGE;
  }
  return total;
}


// ===== SIDEBAR UPDATE =====
function updateSidebar(item, openOnPhone = true) {
  const panel = document.getElementById('church-detail');

  // ---- CHURCH VIEW ----
  if (item.type === 'church') {
    panel.innerHTML = `
      <div class="church-card">
        <div class="church-card-header">
          <div class="church-avatar">
            ${item.pastor_image
              ? `<img src="${item.pastor_image}" alt="${item.name}" ${PHOTO_FALLBACK} />` // Display profile photo
              : `<i class="fas fa-church"></i>`}
          </div>
          <div>
            <h2>${item.name}</h2>
            <p>${item.address}</p>
          </div>
        </div>
        <div class="info-grid">
          <div class="info-item">
            <label>District</label>
            <span>${item.district}</span>
          </div>
          <div class="info-item clickable" id="offerings-card">
            <label>OFFERINGS</label>
            <span id="church-offerings-value">Loading...</span>
          </div>
            <div class="info-item clickable" id="tithes-card">
            <label>TITHES</label>
            <span id="church-tithes-value">Loading...</span>
          </div>
          <div class="info-item">
            <label>Treasurer</label>
            <span id="church-treasurer"></span>
          </div>
        </div>
      </div>`;
    document.getElementById('church-treasurer').textContent = item.treasurer;

    if (openOnPhone && window.innerWidth <= 640) {
      document.getElementById('sidebar').classList.add('open');
      document.getElementById('sidebar-backdrop').classList.add('visible');
    }

    getTithesFilter(item).then(async baseFilter => {
      const [tithesTotals, offeringsTotals] = await Promise.all([
        Promise.all(TITHES_YEARS.map(y => fetchFinanceTotal('tithes',    baseFilter, y))),
        Promise.all(TITHES_YEARS.map(y => fetchFinanceTotal('offerings', baseFilter, y)))
      ]);
      const fmt = n => '₱' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const tEl = document.getElementById('church-tithes-value');
      const oEl = document.getElementById('church-offerings-value');
      if (tEl) tEl.textContent = fmt(tithesTotals.reduce((a, b) => a + b, 0));
      if (oEl) oEl.textContent = fmt(offeringsTotals.reduce((a, b) => a + b, 0));
    }).catch(err => {
      console.warn('[Finance] Failed to load (church view):', err.message);
      const tEl = document.getElementById('church-tithes-value');
      const oEl = document.getElementById('church-offerings-value');
      if (tEl) tEl.textContent = '₱0';
      if (oEl) oEl.textContent = '₱0';
    });

    document.getElementById('tithes-card').addEventListener('click', () => openFinanceModal('tithes', item));
    document.getElementById('offerings-card').addEventListener('click', () => openFinanceModal('offerings', item));

    return;
  }

  // ---- DISTRICT VIEW ----
  panel.innerHTML = `
    <div class="church-card">
      <div class="church-card-header">
        <div class="church-avatar">
          ${item.pastor_image
            ? `<img src="${item.pastor_image}" alt="${item.pastor}" ${PHOTO_FALLBACK}/>`
            : `<i class="fas fa-user"></i>`}
        </div>
        <div>
          <h2>${item.pastor}</h2>
          <p class="church-card-church-name">${item.name}</p>
          <p>${item.address}</p>
        </div>
      </div>
      <div class="info-grid">
        <div class="info-item">
          <label>Contact No.</label>
          <span>${item.contact}</span>
        </div>
        <div class="info-item">
          <label>District</label>
          <span>${item.district}</span>
        </div>
        <div class="info-item clickable" id="tithes-card">
          <label>TITHES</label>
          <span id="district-tithes-value">Loading...</span>
        </div>
        <div class="info-item clickable" id="offerings-card">
          <label>OFFERINGS</label>
          <span id="district-offerings-value">Loading...</span>
        </div>
        <div class="info-item clickable" id="assigned-churches-card" style="grid-column: 1 / -1;">
          <label>Assigned Churches</label>
          <span>${Number(item.members).toLocaleString()}</span>
        </div>
      </div>
      <a href="${item.sheets_url}" target="_blank" rel="noopener" class="btn-sheets">
        <i class="fas fa-table-cells"></i>
        View Google Sheets
      </a>
    </div>`;

  const card = document.getElementById('assigned-churches-card');
  if (card) card.addEventListener('click', () => openChurchesModal(item.id, item.name));

  getTithesFilter(item).then(async baseFilter => {
    const [tithesTotals, offeringsTotals] = await Promise.all([
      Promise.all(TITHES_YEARS.map(y => fetchFinanceTotal('tithes',    baseFilter, y))),
      Promise.all(TITHES_YEARS.map(y => fetchFinanceTotal('offerings', baseFilter, y)))
    ]);
    const fmt = n => '₱' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const tEl = document.getElementById('district-tithes-value');
    const oEl = document.getElementById('district-offerings-value');
    if (tEl) tEl.textContent = fmt(tithesTotals.reduce((a, b) => a + b, 0));
    if (oEl) oEl.textContent = fmt(offeringsTotals.reduce((a, b) => a + b, 0));
  }).catch(err => {
    console.warn('[Finance] Failed to load:', err.message);
  });

  document.getElementById('tithes-card').addEventListener('click', () => openFinanceModal('tithes', item));
  document.getElementById('offerings-card').addEventListener('click', () => openFinanceModal('offerings', item));

  if (openOnPhone && window.innerWidth <= 640) {
    document.getElementById('sidebar').classList.add('open');
    document.getElementById('sidebar-backdrop').classList.add('visible');
  }
}

// ===== STATS =====
function renderStats(data) {
  const uniqueDistricts = new Set(data.map(c => c.district)).size;

  if (currentView === 'district') {
    document.getElementById('stat-districts').textContent = uniqueDistricts;
    document.getElementById('stat-pastors').textContent   = data.length;
    document.querySelector('#stat-districts').closest('.stat-card').querySelector('label').textContent = 'Districts';
    document.querySelector('#stat-pastors').closest('.stat-card').querySelector('label').textContent   = 'Pastors';
    document.querySelector('#stat-districts').closest('.stat-card').querySelector('i').className = 'fas fa-map';
    document.querySelector('#stat-pastors').closest('.stat-card').querySelector('i').className   = 'fas fa-user-tie';
  } else {
    document.getElementById('stat-districts').textContent = data.length;
    document.getElementById('stat-pastors').textContent   = uniqueDistricts;
    document.querySelector('#stat-districts').closest('.stat-card').querySelector('label').textContent = 'Churches';
    document.querySelector('#stat-pastors').closest('.stat-card').querySelector('label').textContent   = 'Districts';
    document.querySelector('#stat-districts').closest('.stat-card').querySelector('i').className = 'fas fa-church';
    document.querySelector('#stat-pastors').closest('.stat-card').querySelector('i').className   = 'fas fa-map';
  }
}

// ===== DISTRICT FILTER =====
function populateDistricts() {
  const select      = document.getElementById('district-filter');
  const current     = select.value;
  const allLabel    = currentView === 'district' ? 'All Districts' : 'All Churches';

  select.innerHTML  = `<option value="">${allLabel}</option>`;

  [...new Set(ALL_DATA.map(c => c.district))].sort().forEach(d => {
    const opt = document.createElement('option');
    opt.value = d;
    opt.textContent = d;
    if (d === current) opt.selected = true;
    select.appendChild(opt);
  });

  if (!select.dataset.bound) {
    select.addEventListener('change', applyFilters);
    select.dataset.bound = 'true';
  }
}

// ===== SEARCH =====
function setupSearch() {
  document.getElementById('search-input').addEventListener('input', applyFilters);
}

function filterData() {
  const query    = document.getElementById('search-input').value.toLowerCase().trim();
  const district = document.getElementById('district-filter').value;
  return ALL_DATA.filter(c => {
    const matchSearch   = !query         || c.pastor.toLowerCase().includes(query);
    const matchDistrict = !district      || c.district === district;
    const matchMission  = !activeMission || c.mission_id === activeMission;
    return matchSearch && matchDistrict && matchMission;
  });
}

function applyFilters() {
  const query = document.getElementById('search-input').value.trim();

  explodeRun++;
  activeMarkerId = null;
  filteredData   = filterData();

  renderMarkers(filteredData);
  renderStats(filteredData);

  // Auto-pan on search
  if (!query || filteredData.length === 0) return;

  if (filteredData.length === 1) {
    const item = filteredData[0];
    activeMarkerId = item.id;
    map.flyTo([item.lat, item.lng], 14, { duration: 0.8 });
    updateSidebar(item);
    renderMarkers(filteredData);
  } else {
    const bounds = L.latLngBounds(filteredData.map(r => [r.lat, r.lng]));
    map.fitBounds(bounds, { padding: [60, 60], maxZoom: 13, animate: true });
  }
}

// ===== RECENT UPDATES =====
function renderRecentUpdates(data) {
  const list   = document.getElementById('recent-list');
  const recent = [...data].slice(0, 4);
  list.innerHTML = recent.map(c => `
    <li>
      <i class="fas fa-${currentView === 'district' ? 'map' : 'church'}"></i>
      <span><strong style="color:var(--text)">${c.name}</strong><br/>${c.updated !== '—' ? c.updated : 'Recently Added'}</span>
    </li>
  `).join('');
}

// ===== LOADING / ERROR =====
function showLoading(visible) {
  const el = document.getElementById('loading-overlay');
  if (!el) return;
  visible ? el.classList.remove('hidden') : setTimeout(() => el.classList.add('hidden'), 400);
}

function showError(msg) {
  const panel = document.getElementById('church-detail');
  if (panel) panel.innerHTML = `
    <div class="detail-placeholder">
      <i class="fas fa-exclamation-triangle" style="color:var(--offline)"></i>
      <p>${msg}</p>
    </div>`;
}

// ===== FINANCE SUMMARY MODAL (shared by Tithes & Offerings) =====
function setupTithesModal() {
  const modal = document.getElementById('tithes-modal');
  document.getElementById('tithes-modal-close').addEventListener('click', () => modal.classList.remove('open'));
  modal.addEventListener('click', e => { if (e.target === modal) modal.classList.remove('open'); });
}

async function openFinanceModal(table, item) {
  const modal = document.getElementById('tithes-modal');
  const body  = document.getElementById('tithes-modal-body');
  const title = document.getElementById('tithes-modal-title');
  const label = table === 'tithes' ? 'Tithes' : 'Offerings';
  const icon  = table === 'tithes' ? 'fa-coins' : 'fa-hand-holding-heart';

  title.innerHTML = `<i class="fas ${icon}"></i> ${label} Summary — ${item.name}`;
  body.innerHTML  = `<div class="modal-loading"><div class="loader-ring"></div><span>Loading...</span></div>`;
  modal.classList.add('open');

  try {
    const baseFilter = await getTithesFilter(item);
    const totals  = await Promise.all(TITHES_YEARS.map(y => fetchFinanceTotal(table, baseFilter, y)));
    const combined = totals.reduce((a, b) => a + b, 0);
    const fmt = n => '₱' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    body.innerHTML =
      TITHES_YEARS.map((y, i) => `
        <div class="tithes-year-row">
          <span class="tithes-year-label">${y}</span>
          <span class="tithes-year-amount">${fmt(totals[i])}</span>
        </div>`).join('') +
      `<div class="tithes-year-row tithes-total-row">
        <span class="tithes-year-label">Total</span>
        <span class="tithes-year-amount">${fmt(combined)}</span>
      </div>`;
  } catch (err) {
    body.innerHTML = `<div class="modal-empty"><i class="fas fa-exclamation-triangle"></i>Failed to load ${label.toLowerCase()}.</div>`;
  }
}

// ===== ASSIGNED CHURCHES MODAL =====
function setupChurchesModal() {
  const modal    = document.getElementById('churches-modal');
  const closeBtn = document.getElementById('modal-close');

  closeBtn.addEventListener('click', closeChurchesModal);
  // Close on backdrop click
  modal.addEventListener('click', e => {
    if (e.target === modal) closeChurchesModal();
  });
  // Close on Escape key
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeChurchesModal();
  });
}

function openChurchesModal(districtId, districtName) {
  const modal = document.getElementById('churches-modal');
  const body  = document.getElementById('modal-body');
  const title = document.getElementById('modal-title');

  title.innerHTML = `<i class="fas fa-church"></i> ${districtName} — Churches`;
  body.innerHTML  = `
    <div class="modal-loading">
      <div class="loader-ring"></div>
      <span>Loading churches...</span>
    </div>`;
  modal.classList.add('open');

  fetchChurchesByDistrict(districtId).then(churches => {
    if (!churches.length) {
      body.innerHTML = `
        <div class="modal-empty">
          <i class="fas fa-church"></i>
          No assigned churches found.
        </div>`;
      return;
    }
    body.innerHTML = churches.map(c => `
      <div class="church-list-item">
        <div class="church-list-item__name">${c.name || '—'}</div>
        <div class="church-list-item__row">
          <i class="fas fa-map-pin"></i>
          <span>${c.address || '—'}</span>
        </div>
      </div>
    `).join('');
  }).catch(() => {
    body.innerHTML = `
      <div class="modal-empty">
        <i class="fas fa-exclamation-triangle"></i>
        Failed to load churches.
      </div>`;
  });
}

function closeChurchesModal() {
  document.getElementById('churches-modal').classList.remove('open');
}

async function fetchChurchesByDistrict(districtId) {
  console.log('[Modal] district_id:', districtId);
  const data = await supabaseFetch(`churches?select=id,name,address&district_id=eq.${districtId}`);
  console.log('[Modal] churches received:', data.length);
  return data;
}

// ===== MOBILE SIDEBAR TOGGLE =====
function setupMobileToggle() {
  const btn      = document.getElementById('sidebar-toggle');
  const closeBtn = document.getElementById('sidebar-close');
  const backdrop = document.getElementById('sidebar-backdrop');
  const sidebar  = document.getElementById('sidebar');

  function openSidebar() {
    sidebar.classList.add('open');
    backdrop.classList.add('visible');
    setTimeout(() => map && map.invalidateSize(), 320);
  }
  function closeSidebar() {
    sidebar.classList.remove('open');
    backdrop.classList.remove('visible');
    setTimeout(() => map && map.invalidateSize(), 320);
  }

  btn.addEventListener('click', () => {
    sidebar.classList.contains('open') ? closeSidebar() : openSidebar();
  });

  if (closeBtn) closeBtn.addEventListener('click', closeSidebar);
  backdrop.addEventListener('click', closeSidebar);

  document.getElementById('map').addEventListener('click', () => {
    if (window.innerWidth <= 768) closeSidebar();
  });
}
