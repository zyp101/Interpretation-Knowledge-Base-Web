/* 全国解译知识库 - 前端逻辑
 * 字段约束：仅展示 区县/作物/时相/截图示例/解译说明
 */
'use strict';

const API = {
  kb: 'national/national_kb.json',
  geoIndex: 'national/geo_index.json',
  prov: 'national/geo/prov.json',
  city: 'national/geo/city.json',
  county: 'national/geo/county.json'
};

const state = {
  kb: null, idx: null,
  season: '秋粮',
  level: 'province',      // province | city | county
  currentProv: null,
  currentCity: null,
  currentCounty: null,
  map: null, layers: {}, geoCache: {},
  entriesByCounty: new Map(),
  cropFilter: '', search: ''
};

const $ = id => document.getElementById(id);
const c6 = gb => String(gb).startsWith('156') ? String(gb).slice(3) : String(gb).slice(-6);

async function loadJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' HTTP ' + r.status);
  return r.json();
}

async function init() {
  try {
    setStatus('正在加载数据…');
    [state.kb, state.idx] = await Promise.all([loadJSON(API.kb), loadJSON(API.geoIndex)]);
    buildIndex();
    initMap();
    bindUI();
    await drillTo('province');
    setStatus('就绪 · 全国 ' + Object.keys(state.idx.province_name).length + ' 个省级单位');
  } catch (e) {
    setStatus('加载失败：' + e.message);
    console.error(e);
  }
}

function setStatus(t) { $('status').textContent = t; }

function buildIndex() {
  const m = new Map();
  for (const e of state.kb.entries) {
    if (!m.has(e.county_code)) m.set(e.county_code, []);
    m.get(e.county_code).push(e);
  }
  state.entriesByCounty = m;
}

function initMap() {
  state.map = L.map('map', { zoomControl: false, preferCanvas: true }).setView([36, 104], 4);
  L.control.zoom({ position: 'topright' }).addTo(state.map);
  // 使用自有天地图行政区边界数据渲染，不叠加境外底图，避免边界表达争议
  state.map.createPane('basePane');
  state.map.getPane('basePane').style.zIndex = 100;
  for (const k of ['prov', 'city', 'county']) state.layers[k] = L.layerGroup().addTo(state.map);
  state.map.on('click', () => {});
}

function bindUI() {
  document.querySelectorAll('.season-btn').forEach(b => {
    b.addEventListener('click', () => {
      state.season = b.dataset.season;
      document.querySelectorAll('.season-btn').forEach(x => x.classList.toggle('active', x === b));
      updateSidebar();
      refreshMapStyle();
    });
  });
  $('crop-search').addEventListener('input', e => {
    state.search = e.target.value.trim();
    updateSidebar();
  });
  $('btn-back').addEventListener('click', goBack);
  $('btn-reset').addEventListener('click', () => drillTo('province'));
}

function hasSeasonData(code) {
  const es = state.entriesByCounty.get(code) || [];
  return es.some(e => e.season === state.season);
}

function hasData(code) {
  const c = String(code);
  if (/^\d{2}0000$/.test(c)) {
    const p = c.slice(0, 2);
    return [...state.entriesByCounty.keys()].some(k => k.startsWith(p) && hasSeasonData(k));
  }
  if (/^\d{4}00$/.test(c)) {
    const city = c.slice(0, 4);
    return [...state.entriesByCounty.keys()].some(k => k.startsWith(city) && hasSeasonData(k));
  }
  return hasSeasonData(c);
}

function countData(code) {
  const c = String(code);
  if (/^\d{2}0000$/.test(c)) {
    const p = c.slice(0, 2);
    return [...state.entriesByCounty.keys()].filter(k => k.startsWith(p) && hasSeasonData(k)).length;
  }
  if (/^\d{4}00$/.test(c)) {
    const city = c.slice(0, 4);
    return [...state.entriesByCounty.keys()].filter(k => k.startsWith(city) && hasSeasonData(k)).length;
  }
  return (state.entriesByCounty.get(c) || []).filter(e => e.season === state.season).length;
}

function coverageColor(code) {
  if (hasData(code)) return '#2e7d32';
  if (state.level === 'county') {
    const ns = state.idx.neighbors[code] || [];
    if (ns.some(n => hasSeasonData(n))) return '#f9a825';
  }
  return '#bdbdbd';
}

async function geo(level) {
  if (!state.geoCache[level]) state.geoCache[level] = await loadJSON(API[level]);
  return state.geoCache[level];
}

function clearLayers(from) {
  const order = ['prov', 'city', 'county'];
  for (const k of order.slice(order.indexOf(from))) state.layers[k].clearLayers();
}

async function drillTo(level, code) {
  state.level = level;
  if (level === 'province') { state.currentProv = null; state.currentCity = null; state.currentCounty = null; }
  if (level === 'city') { state.currentCity = null; state.currentCounty = null; }
  if (level === 'county') { state.currentCounty = null; }
  document.querySelectorAll('.crumb').forEach(x => x.classList.remove('active'));
  $('crumb-' + level).classList.add('active');

  clearLayers(level === 'province' ? 'prov' : level === 'city' ? 'city' : 'county');
  const g = await geo(level === 'province' ? 'prov' : level === 'city' ? 'city' : 'county');
  const ggroup = state.layers[level === 'province' ? 'prov' : level === 'city' ? 'city' : 'county'];

  L.geoJSON(g, {
    style: f => ({
      color: '#fff', weight: level === 'province' ? 1.2 : 0.8,
      fillColor: coverageColor(c6(f.properties.gb)), fillOpacity: 0.75
    }),
    onEachFeature: (f, layer) => {
      const c = c6(f.properties.gb), name = f.properties.name;
      const n = countData(c);
      layer.bindTooltip(name + (n ? ' · ' + n + ' 个县有数据' : ' · 暂无数据'), { sticky: true });
      layer.on('click', ev => {
        L.DomEvent.stopPropagation(ev);
        onAreaClick(level, c, name);
      });
    }
  }).addTo(ggroup);

  if (level === 'province') state.map.fitBounds([[18, 73], [54, 135]]);
  else if (level === 'city' && code) {
    const b = state.idx.bounds_prov[code.slice(0, 2)];
    if (b) state.map.fitBounds(b, { padding: [20, 20] });
  } else if (level === 'county' && code) {
    const b = state.idx.bounds_city[code.slice(0, 4)];
    if (b) state.map.fitBounds(b, { padding: [20, 20] });
  }
  updateSidebar();
}

function onAreaClick(level, code, name) {
  if (level === 'province') {
    state.currentProv = code;
    $('crumb-city').textContent = state.idx.province_name[code.slice(0, 2)] || name;
    drillTo('city', code);
  } else if (level === 'city') {
    state.currentCity = code;
    $('crumb-county').textContent = name;
    drillTo('county', code);
  } else {
    state.currentCounty = code;
    $('crumb-county').textContent = name;
    highlightCounty(code);
    updateSidebar();
  }
}

function highlightCounty(code) {
  state.layers.county.eachLayer(l => {
    if (!l.setStyle || !l.feature) return;
    const c = c6(l.feature.properties.gb);
    l.setStyle({ weight: c === code ? 3 : 0.8, color: c === code ? '#ff4757' : '#fff', fillOpacity: c === code ? 0.9 : 0.75 });
  });
}

function goBack() {
  if (state.level === 'county') drillTo('city', state.currentCity);
  else if (state.level === 'city') drillTo('province');
}

function candidates() {
  const c = state.currentCounty;
  if (!c) return { code: null, name: '', entries: [], source: 'none' };
  const own = (state.entriesByCounty.get(c) || []).filter(e => e.season === state.season);
  if (own.length) return { code: c, name: countyName(c), entries: own, source: 'own' };
  const ns = state.idx.neighbors[c] || [];
  for (const n of ns) {
    const es = (state.entriesByCounty.get(n) || []).filter(e => e.season === state.season);
    if (es.length) return { code: n, name: countyName(n), entries: es, source: 'neighbor' };
  }
  return { code: c, name: countyName(c), entries: [], source: 'empty' };
}

function countyName(code) {
  const g = state.geoCache.county;
  if (!g) return code;
  const f = g.features.find(x => c6(x.properties.gb) === code);
  return f ? f.properties.name : code;
}

function updateSidebar() {
  const box = $('knowledge');
  if (state.level !== 'county' || !state.currentCounty) {
    box.innerHTML = '<div class="empty">请点击地图下钻至县级，查看该县解译知识</div>';
    return;
  }
  const c = candidates();
  if (c.source === 'empty') {
    box.innerHTML = '<div class="empty"><b>暂无数据</b><br>本县及周边接边县暂无「' + state.season + '」解译知识库。</div>';
    return;
  }
  let es = c.entries;
  if (state.search) es = es.filter(e => (e.crop + e.feature).includes(state.search));
  const head = c.source === 'neighbor'
    ? '<div class="notice">本县暂无「' + state.season + '」数据，以下为接边县 <b>' + c.name + '</b> 的参考知识（非本县解译规则）</div>'
    : '<div class="okbar">本县 · ' + c.name + ' · ' + state.season + ' · ' + es.length + ' 条</div>';
  box.innerHTML = head + (es.length ? es.map(card).join('') : '<div class="empty">无匹配条目</div>');
}

function card(e) {
  const shots = (e.shots || []).map(p => '<img loading="lazy" src="national/' + p + '" alt="截图示例">').join('');
  return '<article class="card">' +
    '<div class="row"><span class="crop">' + esc(e.crop) + '</span><span class="phase">' + esc(e.phase) + '</span></div>' +
    '<div class="meta">' + esc(e.county) + ' · ' + esc(e.province) + '</div>' +
    '<div class="desc">' + esc(e.feature || '（暂无解译说明）') + '</div>' +
    (shots ? '<div class="shots">' + shots + '</div>' : '') +
    '</article>';
}

function esc(s) {
  return String(s || '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
}

function refreshMapStyle() {
  for (const k of ['prov', 'city', 'county']) {
    state.layers[k].eachLayer(l => {
      if (!l.setStyle || !l.feature) return;
      const c = c6(l.feature.properties.gb);
      const selected = c === state.currentCounty;
      l.setStyle({
        fillColor: coverageColor(c),
        weight: selected ? 3 : (k === 'prov' ? 1.2 : 0.8),
        color: selected ? '#ff4757' : '#fff',
        fillOpacity: selected ? 0.9 : 0.75
      });
    });
  }
}

init();
