/* 全国解译知识库 - 前端逻辑 v2
 * 公开字段：区县/作物/时相/截图示例/解译说明（不含影像名称等元数据）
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
  level: 'province',
  currentProv: null, currentCity: null, currentCounty: null,
  map: null, layers: {}, geoCache: {},
  entriesByCounty: new Map(),
  search: '', crop: '',
  kbBySeason: {}
};

const $ = id => document.getElementById(id);
const c6 = gb => {
  const s = String(gb || '');
  return s.startsWith('156') ? s.slice(3) : s.slice(-6);
};
const validCode = c => /^\d{6}$/.test(String(c || ''));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, m =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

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
    const n = state.idx.provinces.filter(p => p.code !== '').length;
    setStatus('就绪 · ' + n + ' 个省级单位 · ' + state.kb.entries.length + ' 条解译知识');
  } catch (e) {
    setStatus('加载失败：' + e.message);
    console.error(e);
  }
}

function setStatus(t) { $('status').textContent = t; }

function buildIndex() {
  const m = new Map();
  const bySeason = {};
  for (const e of state.kb.entries) {
    if (!m.has(e.county_code)) m.set(e.county_code, []);
    m.get(e.county_code).push(e);
    if (!bySeason[e.season]) bySeason[e.season] = {};
    if (!bySeason[e.season][e.county_code]) bySeason[e.season][e.county_code] = [];
    bySeason[e.season][e.county_code].push(e);
  }
  state.entriesByCounty = m;
  state.kbBySeason = bySeason;
}

function getEntries(code, season) {
  // 必须严格按季节取数：entriesByCounty 含全部季节，仅用于遍历县码集合
  const s = season || state.season;
  return (state.kbBySeason[s] || {})[code] || [];
}

function initMap() {
  state.map = L.map('map', { zoomControl: false, preferCanvas: true }).setView([36, 104], 4);
  L.control.zoom({ position: 'topright' }).addTo(state.map);
  for (const k of ['prov', 'city', 'county']) state.layers[k] = L.layerGroup().addTo(state.map);
}

function bindUI() {
  document.querySelectorAll('.season-btn').forEach(b => {
    b.addEventListener('click', () => {
      state.season = b.dataset.season;
      document.querySelectorAll('.season-btn').forEach(x => x.classList.toggle('active', x === b));
      const cov = state.kb.meta.season_coverage[state.season] || '';
      $('season-hint').textContent = cov ? '覆盖：' + cov : '';
      state.crop = '';
      $('crop-select').innerHTML = cropOptions();
      updateSidebar();
      refreshMapStyle();
    });
  });
  $('crop-select').addEventListener('change', e => { state.crop = e.target.value; updateSidebar(); });
  $('crop-search').addEventListener('input', e => { state.search = e.target.value.trim(); updateSidebar(); });
  $('btn-back').addEventListener('click', goBack);
  $('btn-reset').addEventListener('click', () => drillTo('province'));
  // 初始化作物下拉（此前遗漏，导致筛选框始终为空）
  $('crop-select').innerHTML = cropOptions();
}

function cropOptions() {
  const set = new Set();
  for (const e of state.kb.entries) {
    if (e.season !== state.season) continue;
    const crops = e.crops && e.crops.length ? e.crops : [e.crop];
    crops.forEach(c => c && set.add(c));
  }
  const sorted = [...set].sort((a, b) => a.localeCompare(b, 'zh'));
  return '<option value="">全部作物（' + sorted.length + ' 种）</option>' +
    sorted.map(c => '<option value="' + esc(c) + '"' + (state.crop === c ? ' selected' : '') + '>' + esc(c) + '</option>').join('');
}

function matchCrop(e) {
  if (!state.crop) return true;
  const crops = e.crops && e.crops.length ? e.crops : [e.crop];
  return crops.some(c => c === state.crop) || e.crop === state.crop;
}

function matchSearch(e) {
  if (!state.search) return true;
  return (String(e.crop) + String(e.feature || '')).includes(state.search);
}

function hasSeasonData(code) { return getEntries(code).length > 0; }

function hasData(code) {
  const c = String(code);
  if (!validCode(c)) return false;
  if (/^\d{2}0000$/.test(c)) return [...state.entriesByCounty.keys()].some(k => k.startsWith(c.slice(0, 2)) && hasSeasonData(k));
  if (/^\d{4}00$/.test(c)) return [...state.entriesByCounty.keys()].some(k => k.startsWith(c.slice(0, 4)) && hasSeasonData(k));
  return hasSeasonData(c);
}

function countData(code) {
  const c = String(code);
  if (!validCode(c)) return 0;
  if (/^\d{2}0000$/.test(c)) return [...state.entriesByCounty.keys()].filter(k => k.startsWith(c.slice(0, 2)) && hasSeasonData(k)).length;
  if (/^\d{4}00$/.test(c)) return [...state.entriesByCounty.keys()].filter(k => k.startsWith(c.slice(0, 4)) && hasSeasonData(k)).length;
  return getEntries(c).length;
}

function coverageColor(code) {
  if (!validCode(code)) return 'transparent';
  if (hasData(code)) return '#2e7d32';
  if (state.level === 'county') {
    const ns = state.idx.neighbors[code] || [];
    if (ns.some(n => hasSeasonData(n))) return '#f9a825';
  }
  return '#5a6270';
}

async function geo(level) {
  if (!state.geoCache[level]) state.geoCache[level] = await loadJSON(API[level]);
  return state.geoCache[level];
}

function clearLayers(from) {
  const order = ['prov', 'city', 'county'];
  for (const k of order.slice(order.indexOf(from))) state.layers[k].clearLayers();
}

function fit(code, level) {
  // 关键修复：bounds_* 键为完整 6 位码（如 340000 / 340100 / 340102）
  let b = null;
  if (level === 'city') b = state.idx.bounds_prov[code];
  else if (level === 'county') b = state.idx.bounds_city[code];
  if (b) state.map.fitBounds(b, { padding: [24, 24], maxZoom: 10 });
}

async function drillTo(level, code) {
  state.level = level;
  if (level === 'province') { state.currentProv = null; state.currentCity = null; state.currentCounty = null; }
  if (level === 'city') { state.currentCity = null; state.currentCounty = null; }
  if (level === 'county') { state.currentCounty = null; }

  document.querySelectorAll('.crumb').forEach(x => x.classList.remove('active'));
  $('crumb-' + level).classList.add('active');

  const key = level === 'province' ? 'prov' : level;
  clearLayers(key);
  const g = await geo(key);

  // 关键修复：过滤无有效 gb 的境界线要素（MultiLineString），避免空代码下钻
  const features = g.features.filter(f => validCode(c6(f.properties.gb)));

  L.geoJSON({ type: 'FeatureCollection', features }, {
    style: f => {
      const c = c6(f.properties.gb);
      return {
        color: f.geometry.type.includes('Line') ? '#ffd54f' : '#fff',
        weight: level === 'province' ? 1.2 : 0.8,
        fillColor: coverageColor(c), fillOpacity: 0.78
      };
    },
    onEachFeature: (f, layer) => {
      const c = c6(f.properties.gb), name = f.properties.name;
      const n = countData(c);
      layer.bindTooltip(name + (n ? ' · ' + n + ' 个县有数据' : ' · 暂无数据'), { sticky: true });
      layer.on('click', ev => { L.DomEvent.stopPropagation(ev); onAreaClick(level, c, name); });
    }
  }).addTo(state.layers[key]);

  if (level === 'province') state.map.fitBounds([[18, 73], [54, 135]]);
  else if (code) fit(code, level);

  $('btn-back').style.visibility = level === 'province' ? 'hidden' : 'visible';
  updateSidebar();
}

function onAreaClick(level, code, name) {
  if (!validCode(code)) return;
  if (level === 'province') {
    state.currentProv = code;
    $('crumb-city').textContent = name;
    $('crumb-county').textContent = '县';
    drillTo('city', code);
  } else if (level === 'city') {
    state.currentCity = code;
    $('crumb-county').textContent = name;
    drillTo('county', code);
  } else {
    state.currentCounty = code;
    highlightCounty(code);
    updateSidebar();
  }
}

function highlightCounty(code) {
  state.layers.county.eachLayer(l => {
    if (!l.setStyle || !l.feature) return;
    const c = c6(l.feature.properties.gb);
    const selected = c === code;
    l.setStyle({ weight: selected ? 3 : 0.8, color: selected ? '#ff4757' : '#fff', fillOpacity: selected ? 0.92 : 0.78 });
  });
}

function goBack() {
  if (state.level === 'county') { $('crumb-county').textContent = '县'; drillTo('city', state.currentCity); }
  else if (state.level === 'city') { $('crumb-city').textContent = '市'; $('crumb-county').textContent = '县'; drillTo('province'); }
}

function countyName(code) {
  const g = state.geoCache.county;
  if (!g) return code;
  const f = g.features.find(x => c6(x.properties.gb) === code);
  return f ? f.properties.name : code;
}

function filtered(entries) {
  return entries.filter(e => matchCrop(e) && matchSearch(e));
}

function updateSidebar() {
  const box = $('knowledge');
  $('season-hint').textContent = state.kb.meta.season_coverage[state.season] || '';
  if (state.level === 'province') { box.innerHTML = provinceSummary(); return; }
  if (state.level === 'city') { box.innerHTML = citySummary(); return; }
  box.innerHTML = countyPanel();
}

function provinceSummary() {
  const all = state.kb.entries.filter(e => e.season === state.season && matchCrop(e) && matchSearch(e));
  const provMap = new Map();
  for (const e of all) {
    if (!provMap.has(e.province)) provMap.set(e.province, { n: 0, counties: new Set(), crops: new Set() });
    const d = provMap.get(e.province);
    d.n++; d.counties.add(e.county_code);
    (e.crops || [e.crop]).forEach(c => c && d.crops.add(c));
  }
  const rows = [...provMap.entries()].sort((a, b) => b[1].n - a[1].n);
  const cards = rows.map(([p, d]) => {
    // 用县码前2位作为省代码，避免省名后缀（省/自治区/市）匹配失败
    const first = d.counties.values().next().value || '';
    const pcode = first.slice(0, 2) + '0000';
    return '<button class="prov-row" data-prov="' + esc(p) + '" data-provcode="' + pcode + '"><b>' + esc(p) + '</b>' +
      '<span>' + d.n + ' 条 · ' + d.counties.size + ' 县 · ' + d.crops.size + ' 作物</span></button>';
  }).join('');
  return '<div class="sumtitle">全国汇总 · ' + state.season + ' · ' + all.length + ' 条</div>' +
    '<div class="hint">点击地图省份，或点击下方省份下钻</div>' +
    (cards || '<div class="empty">当前筛选条件下暂无数据</div>');
}

function citySummary() {
  // 按需加载县 geojson 以显示县名（加载完成后刷新面板）
  if (!state.geoCache.county) {
    geo('county').then(() => { if (state.level === 'city') updateSidebar(); }).catch(() => {});
  }
  // 按县代码前 2 位匹配当前省，避免省名后缀（省/市/自治区）差异
  const p2 = state.currentProv ? state.currentProv.slice(0, 2) : '';
  const provName = state.idx.province_name[p2] || (state.currentProv ? countyName(state.currentProv) : '');
  const all = state.kb.entries.filter(e =>
    e.season === state.season && e.county_code.slice(0, 2) === p2 &&
    matchCrop(e) && matchSearch(e));
  const cityMap = new Map();
  for (const e of all) {
    const c4 = e.county_code.slice(0, 4);
    if (!cityMap.has(c4)) cityMap.set(c4, { n: 0, counties: new Set(), crops: new Set() });
    const d = cityMap.get(c4);
    d.n++; d.counties.add(e.county_code);
    (e.crops || [e.crop]).forEach(c => c && d.crops.add(c));
  }
  const rows = [...cityMap.entries()].sort((a, b) => b[1].n - a[1].n);
  const cards = rows.map(([c4, d]) =>
    '<button class="prov-row" data-city="' + esc(c4) + '00"><b>' + esc(c4) + ' 市</b>' +
    '<span>' + d.n + ' 条 · ' + d.counties.size + ' 县</span></button>').join('');

  // 县列表：若已选市则显示该市各县；否则显示全省有数据的县（按条目数排序，最多12个）
  let countyCodes = [];
  if (state.currentCity) {
    countyCodes = state.idx.county_of_city[state.currentCity.slice(0, 4)] || [];
  } else {
    const counts = new Map();
    for (const e of all) counts.set(e.county_code, (counts.get(e.county_code) || 0) + 1);
    countyCodes = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(x => x[0]);
  }
  const countyRows = countyCodes.map(cc => {
    const n = getEntries(cc).length;
    return '<button class="county-row" data-county="' + esc(cc) + '"><span>' + esc(countyName(cc)) + '</span>' +
      '<em class="' + (n ? 'has' : 'none') + '">' + (n ? n + ' 条' : '暂无') + '</em></button>';
  }).join('');

  return '<div class="sumtitle">' + esc(provName) + ' · 市汇总 · ' + all.length + ' 条</div>' +
    '<div class="hint">' + (state.currentCity ? '点击地图县，或选择下方县查看' : '点击地图地市，或选择下方县继续下钻') + '</div>' +
    (countyRows ? '<div class="subhead">' + (state.currentCity ? '所辖县' : '数据较多县') + '（' + countyCodes.length + '）</div><div class="grid">' + countyRows + '</div>' : '') +
    (cards ? '<div class="subhead">地市分布</div>' + cards : '<div class="empty">当前筛选条件下暂无数据</div>');
}

function countyPanel() {
  const c = state.currentCounty;
  if (!c) return '<div class="empty">请选择县</div>';
  const own = filtered(getEntries(c));
  if (own.length) {
    const crops = new Set();
    own.forEach(e => (e.crops || [e.crop]).forEach(x => x && crops.add(x)));
    return '<div class="okbar">本县 · <b>' + esc(countyName(c)) + '</b> · ' + state.season + ' · ' + own.length + ' 条 · ' + crops.size + ' 种作物</div>' +
      own.map(e => card(e, '')).join('');
  }
  // 接边补缺：展示所有有数据的接边县（最多 6 个），每组标注来源
  const ns = state.idx.neighbors[c] || [];
  const groups = [];
  for (const n of ns) {
    const es = filtered(getEntries(n));
    if (es.length) groups.push({ code: n, name: countyName(n), entries: es });
    if (groups.length >= 6) break;
  }
  if (!groups.length) {
    return '<div class="empty"><b>暂无数据</b><br>本县及周边接边县暂无「' + state.season + '」解译知识库。<br>' +
      '当前全国库覆盖：夏粮/早稻仅安徽，秋粮覆盖 31 个省级单位。</div>';
  }
  const head = '<div class="notice">本县暂无「' + state.season + '」数据，以下为 <b>' + groups.length +
    '</b> 个接边县参考知识（非本县解译规则，仅供目视核实参考）</div>';
  return head + groups.map(g =>
    '<div class="nb-title">接边县：' + esc(g.name) + ' · ' + g.entries.length + ' 条</div>' +
    g.entries.slice(0, 8).map(e => card(e, 'nb')).join('') +
    (g.entries.length > 8 ? '<div class="more">另有 ' + (g.entries.length - 8) + ' 条，可用搜索缩小范围</div>' : '')
  ).join('');
}

function card(e, cls) {
  const shots = (e.shots || []).map(p =>
    '<img loading="lazy" src="national/' + esc(p) + '" alt="截图示例">').join('');
  return '<article class="card ' + (cls || '') + '">' +
    '<div class="row"><span class="crop">' + esc(e.crop) + '</span><span class="phase">' + esc(e.phase) + '</span></div>' +
    '<div class="meta">' + esc(e.county) + ' · ' + esc(e.province) + '</div>' +
    '<div class="desc">' + esc(e.feature || '（该条目暂无解译说明文字）') + '</div>' +
    (shots ? '<div class="shots">' + shots + '</div>' : '') +
    '</article>';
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
        fillOpacity: selected ? 0.92 : 0.78
      });
    });
  }
}

// 右侧汇总列表点击下钻
$('knowledge').addEventListener('click', ev => {
  const b = ev.target.closest('[data-prov],[data-city],[data-county]');
  if (b) {
    if (b.dataset.prov) {
      const p = b.dataset.prov;
      const pcode = b.dataset.provcode;  // 优先用县码推导的省代码
      const f = state.geoCache.prov.features.find(x =>
        x.properties.name === p || (pcode && c6(x.properties.gb) === pcode));
      if (f && validCode(c6(f.properties.gb))) onAreaClick('province', c6(f.properties.gb), f.properties.name);
      else if (pcode && validCode(pcode)) onAreaClick('province', pcode, p);
    } else if (b.dataset.city) {
      const code = b.dataset.city;
      onAreaClick('city', code, code.slice(0, 4) + ' 市');
    } else if (b.dataset.county) {
      const code = b.dataset.county;
      state.level = 'county';
      document.querySelectorAll('.crumb').forEach(x => x.classList.remove('active'));
      $('crumb-county').classList.add('active');
      $('crumb-county').textContent = countyName(code);
      state.currentCounty = code;
      highlightCounty(code);
      updateSidebar();
    }
    return;
  }
  if (ev.target.tagName === 'IMG') {
    $('lightbox-img').src = ev.target.src;
    $('lightbox').style.display = 'flex';
  }
});
$('lightbox').addEventListener('click', () => { $('lightbox').style.display = 'none'; });

init();
