/* 全国解译知识库 - 前端逻辑 v5
 * 优化：按省/市加载轻量边界，卡片分批渲染，地图点击优先响应。
 * 展示：选中区域全部解译标志；顶部按品种筛选；截图下方显示时相和影像；说明在截图下方。
 */
'use strict';

const API = {
  kb: 'national/national_kb.json',
  pheno: 'national/phenology_national.json',
  phenoMap: 'national/pheno_display_map.json',
  geoIndex: 'national/geo_index.json',
  names: 'national/geo/name_index.json',
  prov: 'national/geo/prov_mainland.json',
  nanhai: 'national/geo/nanhai_inset.json',
  nanhaiDash: 'national/geo/nanhai_dash.json'
};

const state = {
  kb: null, idx: null, names: {}, pheno: {}, phenoMap: {},
  level: 'province',
  currentProv: null, currentCity: null, currentCounty: null,
  currentProvName: '', currentCityName: '', currentAreaName: '全国',
  map: null, nanhaiMap: null, layers: {}, geoCache: {},
  labelLayer: null, lineLayer: null, provLabels: [], labelTimer: null,
  byCounty: {}, search: '', cropFilter: '全部', renderToken: 0,
  neighborSet: new Set()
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
    [state.kb, state.idx, state.names, state.pheno, state.phenoMap] = await Promise.all([
      loadJSON(API.kb), loadJSON(API.geoIndex), loadJSON(API.names),
      loadJSON(API.pheno).catch(() => ({})),
      loadJSON(API.phenoMap).catch(() => ({}))
    ]);
    buildIndex();
    initMap();
    await initNanhaiInset();
    bindUI();
    bindPhenoUI();
    await drillTo('province');
    setStatus('就绪 · ' + state.kb.entries.length + ' 条解译知识');
  } catch (e) {
    setStatus('加载失败：' + e.message);
    console.error(e);
  }
}

function setStatus(t) { $('status').textContent = t; }

function buildIndex() {
  const m = {};
  for (const e of state.kb.entries) {
    if (!m[e.county_code]) m[e.county_code] = [];
    m[e.county_code].push(e);
  }
  state.byCounty = m;
}

function getEntries(code) { return state.byCounty[code] || []; }

function initMap() {
  state.map = L.map('map', {
    zoomControl: false,
    scrollWheelZoom: true,
    preferCanvas: true,
    doubleClickZoom: true,
    zoomSnap: 0.1,      // 允许小数级缩放，fitBounds 可精确填满各级地图，避免整数级跳变导致留白
    zoomDelta: 0.1
  }).setView([36, 104], 4);
  for (const k of ['prov', 'city', 'county']) state.layers[k] = L.layerGroup().addTo(state.map);
  // 省级标签与引导线单独成层：不参与 fitBounds，也不随下钻边界被清除
  state.labelLayer = L.layerGroup().addTo(state.map);
  state.lineLayer = L.layerGroup().addTo(state.map);
  const relayout = () => {
    if (state.level !== 'province') return;
    clearTimeout(state.labelTimer);
    state.labelTimer = setTimeout(placeProvinceLabels, 60);
  };
  state.map.on('zoomend moveend', relayout);
  window.addEventListener('resize', relayout);
  setTimeout(() => state.map.invalidateSize(), 0);
}

/* 南海诸岛 inset 小窗：仅在全国视图显示，避免主图被南海诸岛纵向拉伸而留白 */
async function initNanhaiInset() {
  const host = $('nanhai-inset');
  if (!host) return;
  try {
    const [g, dash] = await Promise.all([loadJSON(API.nanhai), loadJSON(API.nanhaiDash)]);
    const m = L.map(host, {
      zoomControl: false, attributionControl: false,
      interactive: false, scrollWheelZoom: false, dragging: false,
      doubleClickZoom: false, boxZoom: false, keyboard: false
    }).setView([11, 113.5], 4);
    // 调亮岛屿：更亮的填充 + 更清晰的边界
    L.geoJSON(g, {
      style: { color: '#e8f5e9', weight: 1.0, fillColor: '#5fbf5f', fillOpacity: 1.0 }
    }).addTo(m);
    // 白色十段线（南海断续线，天地图权威数据）
    L.geoJSON(dash, {
      style: { color: '#ffffff', weight: 2.0, opacity: 1.0 }
    }).addTo(m);
    // 适配范围：岛屿 + 十段线合并
    let b = null;
    const ext = layer => layer.eachLayer(sub => {
      if (!sub.getBounds || !sub.getBounds().isValid()) return;
      const sb = sub.getBounds();
      if (!b) b = L.latLngBounds(sb.getSouthWest(), sb.getNorthEast());
      else b.extend(sb);
    });
    ext(L.geoJSON(g)); ext(L.geoJSON(dash));
    if (b) m.fitBounds(b, { padding: [5, 5] });
    state.nanhaiMap = m;
    setTimeout(() => m.invalidateSize(), 0);
  } catch (e) {
    console.warn('南海诸岛 inset 加载失败', e);
  }
}

function setNanhaiVisible(on) {
  const host = $('nanhai-inset');
  if (!host) return;
  host.style.display = on ? 'block' : 'none';
  if (on && state.nanhaiMap) setTimeout(() => state.nanhaiMap.invalidateSize(), 0);
}

function bindUI() {
  $('crop-search').addEventListener('input', e => {
    state.search = e.target.value.trim();
    syncNeighborSet();
    updateSidebar();
    refreshMapStyle();
  });
  $('crop-filter').addEventListener('change', e => {
    state.cropFilter = e.target.value || '全部';
    syncNeighborSet();
    updateSidebar();
    refreshMapStyle();
  });
  $('btn-back').addEventListener('click', goBack);
  $('btn-reset').addEventListener('click', () => drillTo('province'));
}

function filtered(entries) {
  if (!state.search) return entries;
  const q = state.search;
  return entries.filter(e =>
    [e.county_code, e.county, e.crop, e.crop_original,
      (e.crop_categories || []).join(' '), e.feature, e.phase,
      (e.image_brief || []).map(b => [b.source, b.date, b.res].filter(Boolean).join(' ')).join(' ')]
      .join(' ').includes(q));
}

function hasData(code) {
  const c = String(code);
  if (!validCode(c)) return false;
  if (/^\d{2}0000$/.test(c)) return Object.keys(state.byCounty).some(k => k.startsWith(c.slice(0, 2)));
  if (/^\d{4}00$/.test(c)) return Object.keys(state.byCounty).some(k => k.startsWith(c.slice(0, 4)));
  return getEntries(c).length > 0;
}

function countData(code) {
  const c = String(code);
  if (!validCode(c)) return 0;
  if (/^\d{2}0000$/.test(c)) return Object.keys(state.byCounty).filter(k => k.startsWith(c.slice(0, 2))).length;
  if (/^\d{4}00$/.test(c)) return Object.keys(state.byCounty).filter(k => k.startsWith(c.slice(0, 4))).length;
  return getEntries(c).length;
}

function coverageColor(code) {
  if (!validCode(code)) return 'transparent';
  if (hasData(code)) return '#2e7d32';
  if (state.level === 'county' && state.neighborSet.has(code)) return '#f9a825';
  return '#5a6270';
}

/* 极小省级区域（港澳）在 Canvas 渲染下只有 1~6 像素，鼠标无法点中；
 * 台湾等 MultiPolygon 的包围盒中心落在海上，也会点不中。
 * 为这些区域在陆地实际位置添加透明圆形点击热区，保证可下钻。 */
const PROV_HIT_POINTS = {
  '710000': [23.78, 121.01],  // 台湾
  '810000': [22.55, 114.55],  // 香港（略偏右，与澳门热区拉开）
  '820000': [22.10, 113.30]   // 澳门（略偏左）
};
function addSmallAreaHitAreas(level) {
  if (!state.hitLayer) state.hitLayer = L.layerGroup().addTo(state.map);
  state.hitLayer.clearLayers();
  let targets = [];
  if (level === 'province') {
    targets = Object.entries(PROV_HIT_POINTS).map(([code, ll]) => ({
      code, ll, name: state.names[code] || state.idx.province_name[code.slice(0, 2)] || code, from: 'province'
    }));
  } else if (level === 'city' && PROV_HIT_POINTS[state.currentProv]) {
    // 直辖市/港澳台市级层只有 1 个省级要素，点击后进县级。
    // 用当前市级要素的真实中心（而非省级视图的偏移热区点），避免市级放大后落到容器外。
    const code = state.currentProv;
    let center = PROV_HIT_POINTS[code];
    let b = null;
    state.layers.city.eachLayer(sub => {
      if (!sub.getBounds || !sub.getBounds().isValid()) return;
      const sb = sub.getBounds();
      if (!b) b = L.latLngBounds(sb.getSouthWest(), sb.getNorthEast()); else b.extend(sb);
    });
    if (b) center = [b.getCenter().lat, b.getCenter().lng];
    targets = [{ code, ll: center, name: state.currentAreaName, from: 'city' }];
  }
  for (const t of targets) {
    const marker = L.circleMarker(t.ll, {
      radius: 7, stroke: false, fillColor: '#fff', fillOpacity: 0.001,
      interactive: true, bubblingMouseEvents: false
    });
    marker.on('click', ev => {
      if (ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent);
      onAreaClick(t.from, t.code, t.name);
    });
    marker.addTo(state.hitLayer);
  }
}

/* 省级标签：早期用 tooltip offset 微调，密集区仍会遮挡。现改为独立标签 + 自动布局：
 * ① 锚点取省域最大内接圆中心（polylabel 近似），不再用 bounds 中心，避免标签跑出省界/落海上；
 * ② 屏幕空间贪心避让，允许更大偏移，并用引导线指回锚点；
 * ③ 标签本身可点击并绑定对应省份，偏移再大也不会误点到邻省。 */
const PROV_LABEL_OFFSET = {
  '110000': [6, -12], '120000': [-10, 10], '310000': [12, 2], '500000': [-10, 8],
  '810000': [8, -10], '820000': [-10, 12], '710000': [10, 0], '460000': [0, 12]
}; // 历史微调表，保留供参考；布局算法不再依赖它

function ringAreaCentroid(ring) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const x1 = ring[j][0], y1 = ring[j][1], x2 = ring[i][0], y2 = ring[i][1];
    const f = x1 * y2 - x2 * y1;
    a += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
  }
  if (Math.abs(a) < 1e-12) return null;
  a *= 0.5;
  return { area: Math.abs(a), cx: cx / (6 * a), cy: cy / (6 * a) };
}

function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (((yi > p[1]) !== (yj > p[1])) &&
        (p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

function distToRing(p, ring) {
  let min = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const x1 = ring[j][0], y1 = ring[j][1], x2 = ring[i][0], y2 = ring[i][1];
    const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    let t = l2 ? ((p[0] - x1) * dx + (p[1] - y1) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(p[0] - (x1 + t * dx), p[1] - (y1 + t * dy));
    if (d < min) min = d;
  }
  return min;
}

/* 返回省域最大内接圆近似点（[lat,lng]），比 bounds 中心更适合放标签。 */
function provinceAnchor(feature) {
  const g = feature && feature.geometry;
  if (!g) return null;
  const polys = g.type === 'Polygon' ? [g.coordinates]
              : (g.type === 'MultiPolygon' ? g.coordinates : []);
  let best = null;
  for (const poly of polys) {
    const ring = poly && poly[0];
    if (!ring || ring.length < 4) continue;
    const ac = ringAreaCentroid(ring);
    if (!ac) continue;
    if (!best || ac.area > best.area) best = { ring, area: ac.area, cx: ac.cx, cy: ac.cy };
  }
  if (!best) return null;
  const ring = best.ring;
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const p of ring) {
    if (p[0] < minx) minx = p[0]; if (p[0] > maxx) maxx = p[0];
    if (p[1] < miny) miny = p[1]; if (p[1] > maxy) maxy = p[1];
  }
  let bp = [best.cx, best.cy];
  let bd = pointInRing(bp, ring) ? distToRing(bp, ring) : -1;
  const N = 22;
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
    const p = [minx + (maxx - minx) * i / N, miny + (maxy - miny) * j / N];
    if (!pointInRing(p, ring)) continue;
    const d = distToRing(p, ring);
    if (d > bd) { bd = d; bp = p; }
  }
  let sx = (maxx - minx) / N, sy = (maxy - miny) / N;
  for (let r = 0; r < 3; r++) {
    sx /= 3; sy /= 3;
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
      const p = [bp[0] + i * sx, bp[1] + j * sy];
      if (!pointInRing(p, ring)) continue;
      const d = distToRing(p, ring);
      if (d > bd) { bd = d; bp = p; }
    }
  }
  return [bp[1], bp[0]];
}

const LABEL_OFFSETS = (() => {
  const out = [[0, 0]];
  for (const r of [10, 20, 32, 46, 62, 80]) {
    const n = r <= 32 ? 8 : 12;
    for (let k = 0; k < n; k++) {
      const a = 2 * Math.PI * k / n;
      out.push([Math.round(Math.cos(a) * r), Math.round(Math.sin(a) * r)]);
    }
  }
  return out;
})();

function rectArea(a, b) {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

function labelReservedRects() {
  const mr = state.map.getContainer().getBoundingClientRect();
  const out = [];
  const add = (sel, pad) => {
    const el = document.querySelector(sel);
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    out.push({ left: r.left - mr.left - pad, top: r.top - mr.top - pad,
               right: r.right - mr.left + pad, bottom: r.bottom - mr.top + pad });
  };
  add('.crumbs', 8); add('.legend', 8); add('#nanhai-inset', 6);
  return out;
}

/* 省级标签屏幕空间避让：优先贴近锚点；冲突时按候选环外移，并画引导线指回省域。 */
function placeProvinceLabels() {
  if (state.level !== 'province' || !state.provLabels.length || !state.map) return;
  const size = state.map.getSize();
  if (!size || !size.x) return;
  if (state.lineLayer) state.lineLayer.clearLayers();
  const reserved = labelReservedRects();
  const items = [];
  for (const o of state.provLabels) {
    const el = o.marker.getElement() && o.marker.getElement().firstElementChild;
    if (!el) continue;
    items.push({ ...o, w: el.offsetWidth || 40, h: el.offsetHeight || 14 });
  }
  // 极小/密集区域优先布局，避免被大省先占位置后推到远离本省的地方
  const PRIORITY = ['820000', '810000', '110000', '120000', '310000', '710000',
                    '460000', '500000', '340000', '320000', '330000', '370000'];
  const pri = c => { const i = PRIORITY.indexOf(c); return i < 0 ? 99 : i; };
  items.sort((a, b) => {
    if (pri(a.code) !== pri(b.code)) return pri(a.code) - pri(b.code);
    const pa = state.map.latLngToContainerPoint(a.anchor);
    const pb = state.map.latLngToContainerPoint(b.anchor);
    return pa.y - pb.y || pa.x - pb.x;
  });
  const placed = [];
  for (const it of items) {
    const p = state.map.latLngToContainerPoint(it.anchor);
    let best = null;
    for (const off of LABEL_OFFSETS) {
      const cx = p.x + off[0], cy = p.y + off[1];
      const r = { left: cx - it.w / 2, top: cy - it.h / 2,
                  right: cx + it.w / 2, bottom: cy + it.h / 2 };
      let ov = 0;
      for (const q of placed) ov += rectArea(r, q);
      for (const q of reserved) ov += rectArea(r, q) * 4;
      let outside = 0;
      if (r.left < 3) outside += (3 - r.left) * it.h;
      if (r.right > size.x - 3) outside += (r.right - size.x + 3) * it.h;
      if (r.top < 3) outside += (3 - r.top) * it.w;
      if (r.bottom > size.y - 3) outside += (r.bottom - size.y + 3) * it.w;
      const d = Math.hypot(off[0], off[1]);
      const cost = ov + outside * 3 + d * 1.2;
      if (!best || cost < best.cost) best = { cx, cy, r, cost, d };
      if (ov === 0 && outside === 0 && d <= 28) break;
    }
    const ll = state.map.containerPointToLatLng([best.cx, best.cy]);
    it.marker.setLatLng(ll);
    placed.push(best.r);
    if (best.d > 12 && state.lineLayer) {
      // 引导线画到标签边缘而不是中心，避免被标签底色盖住看不到
      const vx = p.x - best.cx, vy = p.y - best.cy;
      const sx = (it.w / 2 + 1) / Math.max(Math.abs(vx), 1e-6);
      const sy = (it.h / 2 + 1) / Math.max(Math.abs(vy), 1e-6);
      const t = Math.min(sx, sy, 1);
      const edge = state.map.containerPointToLatLng([best.cx + vx * t, best.cy + vy * t]);
      L.polyline([it.anchor, edge], {
        color: 'rgba(255,255,255,.85)', weight: 1.4, opacity: .95, interactive: false
      }).addTo(state.lineLayer);
      L.circleMarker(it.anchor, {
        radius: 2, color: '#fff', weight: 1, fillColor: '#fff', fillOpacity: .9,
        interactive: false
      }).addTo(state.lineLayer);
    }
  }
}

/* 直辖市（北京/天津/上海/重庆/台湾/香港/澳门）在市级层只有 1 个省级要素，
 * 缺少地级市中间层，县级文件按省码下的实际前缀命名（如北京 1101、重庆 5001+5002）。
 * 这里统一用「县文件前缀表」按省码匹配，兼容直辖市与普通省。 */
const MUNI_COUNTY_PREFIX = {
  '11': ['1101'], '12': ['1201'], '31': ['3101'],
  '50': ['5001', '5002'], '71': ['7100'], '81': ['8101'], '82': ['8200']
};
// 县文件前缀：优先从 geo_index 的 county_of_city 县码列表派生（数据驱动），硬编码映射兜底
function countyPrefixesByProv(p2) {
  const coc = state.idx && state.idx.county_of_city;
  // 直辖市/港澳台：按省级码派生的检索键（110000→1100）取县码，再派生文件前缀
  const muniKey = p2 + '00';
  if (coc && coc[muniKey] && coc[muniKey].length) {
    return [...new Set(coc[muniKey].map(c => String(c).slice(0, 4)))];
  }
  if (MUNI_COUNTY_PREFIX[p2]) return MUNI_COUNTY_PREFIX[p2];
  // 普通省：4 位市码本身即文件前缀
  const c4 = (state.currentCity || '').slice(0, 4);
  return c4 ? [c4] : [];
}

function geoUrls(level) {
  if (level === 'prov') return [API.prov];
  if (level === 'city') return ['national/geo/sub/city_' + (state.currentProv || '').slice(0, 2) + '.json'];
  if (level === 'county') {
    const p2 = (state.currentProv || '').slice(0, 2);
    const prefixes = countyPrefixesByProv(p2);
    return prefixes.map(p => 'national/geo/sub/county_' + p + '.json');
  }
  return [];
}

async function geo(level) {
  const urls = geoUrls(level);
  if (!urls.length) throw new Error('未知边界层级：' + level);
  const parts = [];
  for (const url of urls) {
    if (!state.geoCache[url]) {
      try { state.geoCache[url] = await loadJSON(url); }
      catch (e) { console.warn('边界加载失败', url, e); continue; }
    }
    parts.push(state.geoCache[url]);
  }
  if (!parts.length) return { type: 'FeatureCollection', features: [] };
  if (parts.length === 1) return parts[0];
  return { type: 'FeatureCollection', features: parts.flatMap(g => g.features || []) };
}

// 单文件 URL（兼容旧调用）
function geoUrl(level) { return (geoUrls(level)[0]) || ''; }

function clearLayers() {
  // 每次下钻只保留当前层级边界，清除省/市/县全部旧图层
  for (const k of ['prov', 'city', 'county']) state.layers[k].clearLayers();
}

/* 用当前渲染图层的真实边界适配视口，保证地图居中且尽量填满、不留白、不遮挡。
 * 顶部有面包屑工具条（约 46px），用 paddingTopLeft 预留空间避免遮挡。 */
function fitLayer(key) {
  const layer = state.layers[key];
  if (!layer) return;
  let b = null;
  layer.eachLayer(sub => {
    if (!sub.getBounds) return;
    const sb = sub.getBounds();
    if (!sb.isValid()) return;
    if (!b) b = L.latLngBounds(sb.getSouthWest(), sb.getNorthEast());
    else b.extend(sb);
  });
  if (b && b.isValid()) {
    const padTop = 72, padSide = 12, padBottom = 12;
    state.map.fitBounds(b, {
      paddingTopLeft: [padSide, padTop],
      paddingBottomRight: [padSide, padBottom],
      maxZoom: 12,
      animate: false
    });
  }
}

function fit(code, level) {
  const key = level === 'city' ? 'city' : 'county';
  fitLayer(key);
}

/* 标签自动避让：迭代检测 tooltip 矩形重叠，对重叠标签逐步调整 offset 直到分散。
 * 初始 offset 取 PROV_LABEL_OFFSET（若有），算法在其基础上精修。
 * 仅对当前层级图层执行；每次地图稳定后调用。 */
function autoAvoidLabels(key) {
  const layer = state.layers[key];
  if (!layer) return;
  const items = [];
  layer.eachLayer(g => {
    if (!g.eachLayer) return;
    g.eachLayer(sub => {
      const tip = sub.getTooltip && sub.getTooltip();
      if (!tip || !tip.getElement()) return;
      const o = tip.options.offset || [0, 0];
      items.push({ tip, ox: o[0], oy: o[1], el: tip.getElement(),
                   name: (sub.feature && sub.feature.properties && sub.feature.properties.name) || '' });
    });
  });
  if (items.length < 2) return;
  // 候选偏移方向（按距离递增，优先小幅调整）
  const dirs = [[0,0],[0,-14],[0,14],[-16,0],[16,0],[-16,-14],[16,-14],[-16,14],[16,14],
                [0,-28],[0,28],[-32,0],[32,0],[-32,-14],[32,-14],[-32,14],[32,14],
                [-16,-28],[16,-28],[-16,28],[16,28],[-48,0],[48,0],[0,-42],[0,42]];
  const overlap = (a, b) => {
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    const ox = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
    const oy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
    return ox > 2 && oy > 2 ? ox * oy : 0;
  };
  for (let iter = 0; iter < 6; iter++) {
    let changed = false;
    // 按重叠面积降序处理
    const pairs = [];
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) {
        const ov = overlap(items[i].el, items[j].el);
        if (ov) pairs.push({ i, j, ov });
      }
    if (!pairs.length) break;
    pairs.sort((a, b) => b.ov - a.ov);
    const handled = new Set();
    for (const p of pairs) {
      if (handled.has(p.i) || handled.has(p.j)) continue;
      // 尝试移动后者到候选位置，选重叠总面积最小者
      const target = items[p.j];
      let best = null;
      const setOff = (tip, x, y) => { tip.options.offset = [x, y]; tip.update(); };
      for (const d of dirs) {
        const nx = target.ox + d[0], ny = target.oy + d[1];
        setOff(target.tip, nx, ny);
        let cost = 0;
        for (const other of items) {
          if (other === target) continue;
          cost += overlap(target.el, other.el);
        }
        if (!best || cost < best.cost) best = { nx, ny, cost };
        if (cost === 0) break;
      }
      target.ox = best.nx; target.oy = best.ny;
      setOff(target.tip, best.nx, best.ny);
      handled.add(p.i); handled.add(p.j);
      changed = true;
    }
    if (!changed) break;
  }
}

function codeFromFeature(f) { return c6(f && f.properties && f.properties.gb); }

function visibleFeatures(level, g) {
  let features = (g.features || []).filter(f => validCode(codeFromFeature(f)));
  if (level === 'city' && state.currentProv) {
    const p2 = state.currentProv.slice(0, 2);
    features = features.filter(f => codeFromFeature(f).startsWith(p2));
  }
  if (level === 'county' && state.currentCity) {
    const cc = state.currentCity;
    // 直辖市：currentCity 后4位为0000，按 2 位省码过滤；普通市按 4 位市码
    const isMuni = cc.slice(2) === '0000';
    const prefix = isMuni ? cc.slice(0, 2) : cc.slice(0, 4);
    features = features.filter(f => codeFromFeature(f).startsWith(prefix));
  }
  return features;
}

async function drillTo(level, code) {
  state.level = level;
  setNanhaiVisible(level === 'province');
  state.neighborSet = new Set();
  state.cropFilter = '全部';
  const filter = $('crop-filter');
  if (filter) filter.value = '全部';

  if (level === 'province') {
    state.currentProv = null;
    state.currentCity = null;
    state.currentCounty = null;
    state.currentProvName = '';
    state.currentCityName = '';
    state.currentAreaName = '全国';
  } else if (level === 'city') {
    if (code) state.currentProv = code;
    state.currentCity = null;
    state.currentCounty = null;
    const p2 = (state.currentProv || '').slice(0, 2);
    state.currentAreaName = state.names[p2 + '0000'] || state.idx.province_name[p2] || state.currentProvName || '省级区域';
  } else if (level === 'county') {
    if (code) state.currentCity = code;
    state.currentCounty = null;
    state.currentAreaName = state.names[state.currentCity] || state.currentCityName || '市级区域';
  }

  document.querySelectorAll('.crumb').forEach(x => x.classList.remove('active'));
  $('crumb-' + level).classList.add('active');
  $('crumb-city').textContent = state.currentAreaName === '全国' ? '市' : state.currentAreaName;
  $('crumb-county').textContent = '县';

  const key = level === 'province' ? 'prov' : level;
  clearLayers();
  state.provLabels = [];
  if (state.labelLayer) state.labelLayer.clearLayers();
  if (state.lineLayer) state.lineLayer.clearLayers();

  // 先给出区域标题，避免边界文件请求期间右侧空白
  beginRegionPanel('正在加载 ' + state.currentAreaName + ' 边界…');

  const g = await geo(key);
  const features = visibleFeatures(level, g);

  L.geoJSON({ type: 'FeatureCollection', features }, {
    style: f => ({
      color: '#fff', weight: level === 'province' ? 1.2 : 0.9,
      fillColor: coverageColor(codeFromFeature(f)), fillOpacity: 0.78
    }),
    onEachFeature: (f, layer) => {
      const c = codeFromFeature(f);
      const name = f.properties.name || state.names[c] || c;
      const n = countData(c);
      // 完整名称 + 解译标志数量（各级一致）
      let sub;
      if (level === 'county' && !hasData(c) && (state.idx.neighbors[c] || []).some(x => getEntries(x).length)) {
        sub = '接边县有数据';
      } else if (n) {
        sub = n + ' 条解译标志';
      } else {
        sub = '暂无数据';
      }
      // 省级：独立可点击标签（锚点+自动避让，只显示省名）；市/县：名称 + 数量两行
      if (level === 'province') {
        // 标签锚点优先用真实边界的几何内点；港澳的 PROV_HIT_POINTS 仅用于极小区域点击热区
        const anchor = provinceAnchor(f) || PROV_HIT_POINTS[c];
        if (anchor && state.labelLayer) {
          // 港澳及自治区全称过长，在全国尺度会挤压邻省标签；图上用通用简称，悬停/下钻仍保留全称
          const disp = ({ '810000': '香港', '820000': '澳门', '450000': '广西',
                          '650000': '新疆', '150000': '内蒙古', '640000': '宁夏',
                          '540000': '西藏' })[c] || name;
          const icon = L.divIcon({
            className: 'prov-label-wrap',
            html: '<div class="area-label lbl-prov" title="' + esc(name) + '">' + esc(disp) + '</div>',
            iconSize: [0, 0], iconAnchor: [0, 0]
          });
          const lm = L.marker(anchor, { icon, keyboard: false, zIndexOffset: 1000 });
          lm.on('click', ev => {
            if (ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent);
            onAreaClick('province', c, name);
          });
          lm.addTo(state.labelLayer);
          state.provLabels.push({ marker: lm, anchor: L.latLng(anchor), code: c, name });
        }
      } else {
        const label = esc(name) + '<br><span class="lbl-sub">' + esc(sub) + '</span>';
        layer.bindTooltip(label, { permanent: true, direction: 'center', className: 'area-label' });
      }
      layer.on('click', ev => {
        if (ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent);
        onAreaClick(level, c, name);
      });
    }
  }).addTo(state.layers[key]);

  // 极小省级区域添加透明点击热区（港澳台）
  addSmallAreaHitAreas(level);

  if (level === 'province') fitLayer('prov');
  else if (code) fit(code, level);

  // 地图稳定后刷新尺寸，再按真实像素位置排布省级标签
  setTimeout(() => {
    state.map.invalidateSize();
    if (level === 'province') placeProvinceLabels();
  }, 30);
  $('btn-back').style.visibility = level === 'province' ? 'hidden' : 'visible';
  updateSidebar();
}

function onAreaClick(level, code, name) {
  if (!validCode(code)) return;
  if (level === 'province') {
    state.currentProv = code;
    state.currentProvName = name;
    drillTo('city', code);
  } else if (level === 'city') {
    state.currentCity = code;
    state.currentCityName = name;
    drillTo('county', code);
  } else {
    state.currentCounty = code;
    state.currentAreaName = state.names[code] || countyName(code);
    state.neighborSet = new Set(referenceCandidates(code).codes);
    $('crumb-county').textContent = state.currentAreaName;
    highlightCounty(code);
    updateSidebar();
  }
}

function highlightCounty(code) {
  state.layers.county.eachLayer(l => {
    if (!l.setStyle || !l.feature) return;
    const c = codeFromFeature(l.feature);
    const selected = c === code;
    const isNeighbor = state.neighborSet.has(c);
    l.setStyle({
      weight: selected ? 3 : (isNeighbor ? 2 : 0.8),
      color: selected ? '#ff4757' : (isNeighbor ? '#f9a825' : '#fff'),
      fillOpacity: selected ? 0.92 : (isNeighbor ? 0.88 : 0.78)
    });
  });
}

function goBack() {
  if (state.level === 'county') {
    state.currentCounty = null;
    state.currentAreaName = state.currentCityName || state.names[state.currentCity] || '市级区域';
    drillTo('city', state.currentProv);
  } else if (state.level === 'city') {
    drillTo('province');
  }
}

function countyName(code) { return state.names[code] || code; }

/* 右侧区域范围 */
function baseScopeEntries() {
  const all = filtered(state.kb.entries || []);
  if (state.level === 'province') return all;
  if (state.level === 'city') {
    const p2 = (state.currentProv || '').slice(0, 2);
    return p2 ? all.filter(e => String(e.county_code).startsWith(p2)) : all;
  }
  if (state.level === 'county') {
    if (state.currentCounty) return all.filter(e => String(e.county_code) === state.currentCounty);
    const c4 = (state.currentCity || '').slice(0, 4);
    return c4 ? all.filter(e => String(e.county_code).startsWith(c4)) : all;
  }
  return all;
}

function inCrop(e, crop) {
  if (crop === '全部') return true;
  if (e.crop_categories && e.crop_categories.length) return e.crop_categories.indexOf(crop) >= 0;
  return e.crop === crop;
}

function scopeEntries(base) {
  const list = base || baseScopeEntries();
  return list.filter(e => inCrop(e, state.cropFilter));
}

function refreshCropOptions(base) {
  const sel = $('crop-filter');
  if (!sel) return;
  const cropSet = new Set();
  base.forEach(e => {
    if (e.crop_categories && e.crop_categories.length) e.crop_categories.forEach(c => cropSet.add(c));
    else if (e.crop) cropSet.add(e.crop);
  });
  const crops = [...cropSet].sort((a, b) => a.localeCompare(b));
  if (state.cropFilter !== '全部' && !crops.includes(state.cropFilter)) state.cropFilter = '全部';
  sel.innerHTML = '<option value="全部">全部品种（' + crops.length + '）</option>' +
    crops.map(c => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');
  sel.value = state.cropFilter;
}

function beginRegionPanel(msg) {
  state.renderToken++;
  const box = $('knowledge');
  if (!box) return;
  box.innerHTML = '<div class="sumtitle">' + esc(state.currentAreaName || '全国') + '</div><div class="empty">' + esc(msg) + '</div>';
  if ($('pheno-body')) $('pheno-body').innerHTML = '<div class="pheno-empty">正在加载物候…</div>';
}

function updateSidebar() {
  const token = ++state.renderToken;
  const base = baseScopeEntries();
  refreshCropOptions(base);
  const entries = scopeEntries(base);

  const levelText = state.level === 'province' ? '全国汇总' :
    (state.level === 'city' ? '省级区域' : (state.currentCounty ? '县级区域' : '市级区域'));
  const title = state.currentAreaName || '全国';

  if (state.level === 'county' && state.currentCounty && entries.length === 0) {
    $('knowledge').innerHTML = '<div class="sumtitle">' + esc(levelText + '：' + title) + '</div>' + neighborPanel(state.currentCounty);
    renderPhenoCalendar();
    return;
  }

  const groups = new Map();
  for (const e of entries) {
    const code = String(e.county_code || '');
    if (!groups.has(code)) groups.set(code, { name: e.county || countyName(code), items: [] });
    groups.get(code).items.push(e);
  }
  const sorted = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  const box = $('knowledge');
  box.innerHTML =
    '<div class="sumtitle">' + esc(levelText + '：' + title) + ' · ' + entries.length + ' 条解译标志</div>' +
    '<div class="hint">当前区域全部解译标志；顶部可切换品种，左侧地图可继续下钻。</div>' +
    '<div id="render-progress" class="render-progress">正在渲染 0 / ' + entries.length + '</div>' +
    '<div id="entry-list"></div>';

  const queue = [];
  for (const [code, g] of sorted) {
    g.items.sort((a, b) => String(a.crop || '').localeCompare(String(b.crop || '')) || String(a.phase || '').localeCompare(String(b.phase || '')));
    queue.push('<div class="group-head"><span>' + esc(g.name || code) + '（' + esc(code) + '）</span><em>' + g.items.length + ' 条</em></div>');
    for (const e of g.items) queue.push(e);
  }

  renderQueue(queue, token, entries.length);
  renderPhenoCalendar();
}

function renderQueue(queue, token, total) {
  const list = $('entry-list');
  const progress = $('render-progress');
  if (!list || !progress) return;
  let i = 0;
  const step = () => {
    if (token !== state.renderToken) return;
    const end = Math.min(queue.length, i + 80);
    let html = '';
    for (; i < end; i++) {
      const item = queue[i];
      html += typeof item === 'string' ? item : card(item);
    }
    if (html) list.insertAdjacentHTML('beforeend', html);
    progress.textContent = '已渲染 ' + i + ' / ' + queue.length + ' 项（' + total + ' 条解译标志）';
    if (i < queue.length) setTimeout(step, 0);
    else progress.style.display = 'none';
  };
  setTimeout(step, 0);
}

function referenceCandidates(c) {
  const has = code => filtered(getEntries(code)).some(e => inCrop(e, state.cropFilter));
  // 1. 周边接边县
  const ns = state.idx.neighbors[c] || [];
  let codes = ns.filter(has);
  if (codes.length) return { level: '周边接边县', codes };
  // 2. 本市其他县
  const city4 = String(c).slice(0, 4);
  codes = Object.keys(state.byCounty).filter(k => k !== c && k.startsWith(city4) && has(k));
  if (codes.length) {
    codes.sort((a, b) => getEntries(b).length - getEntries(a).length);
    return { level: '本市其他县', codes };
  }
  // 3. 本省其他县
  const prov2 = String(c).slice(0, 2);
  codes = Object.keys(state.byCounty).filter(k => k !== c && k.startsWith(prov2) && has(k));
  if (codes.length) {
    codes.sort((a, b) => getEntries(b).length - getEntries(a).length);
    return { level: '本省其他县', codes };
  }
  return { level: '', codes: [] };
}

function syncNeighborSet() {
  if (state.level !== 'county' || !state.currentCounty) return;
  state.neighborSet = new Set(referenceCandidates(state.currentCounty).codes);
}

function neighborPanel(c) {
  const cropText = state.cropFilter === '全部' ? '全部品种' : state.cropFilter;
  const ref = referenceCandidates(c);
  let note;
  if (ref.level === '周边接边县') {
    note = '<b>本县暂无' + esc(cropText) + '解译标志信息</b>；可参考周边接边县解译标志，仅供参考，不代表本县规则。';
  } else if (ref.level === '本市其他县') {
    note = '<b>本县暂无' + esc(cropText) + '解译标志信息</b>；周边接边县也暂无参考，可参考本市其他县解译标志，仅供参考，不代表本县规则。';
  } else if (ref.level === '本省其他县') {
    note = '<b>本县暂无' + esc(cropText) + '解译标志信息</b>；周边及本市均暂无参考，可参考本省其他县解译标志，仅供参考，不代表本县规则。';
  } else {
    note = '<b>本县暂无' + esc(cropText) + '解译标志信息</b>；周边接边县、本市其他县、本省其他县均无可参考解译标志。';
  }
  const noteHtml = '<div class="notice hint">' + note + '</div>';

  const groups = [];
  for (const n of ref.codes) {
    const es = filtered(getEntries(n)).filter(e => inCrop(e, state.cropFilter));
    if (es.length) groups.push({ code: n, name: countyName(n), entries: es });
    if (groups.length >= 6) break;
  }
  if (!groups.length) return noteHtml;

  return noteHtml + '<div class="hint">共 ' + groups.length + ' 个' + esc(ref.level) + '提供参考；地图中已用橙色标出。</div>' +
    groups.map(g =>
      '<div class="nb-title">' + esc(ref.level) + '：' + esc(g.name) + '（' + esc(g.code) + '）· ' + g.entries.length + ' 条</div>' +
      g.entries.slice(0, 6).map(e => card(e)).join('') +
      (g.entries.length > 6 ? '<div class="more">另有 ' + (g.entries.length - 6) + ' 条，可用搜索缩小范围</div>' : '')
    ).join('');
}

/* 把解译说明按“波段/时相标记：”切成片段，尽量与截图一一对应。
 * 支持两类格式：
 *   A) 6月假彩色（432）：描述；8月假彩色（243）：描述
 *   B) 前时相：真彩色：描述。假彩色：描述。后时相：真彩色：...
 * 解析不出时返回 null，前端回退显示完整说明。 */
function parseFeatureSegs(feature) {
  const s = String(feature || '').replace(/\s+/g, ' ').trim();
  const re = /([^。；;：:]{0,12}(?:真彩色|假彩色|前时相|后时相|\d{3})[^。；;：:]{0,6})[：:]/g;
  const marks = [];
  let m;
  while ((m = re.exec(s)) !== null) marks.push({ p: m.index, e: re.lastIndex, label: m[1].trim() });
  if (marks.length < 2) return null;
  const out = [];
  for (let i = 0; i < marks.length; i++) {
    const en = i + 1 < marks.length ? marks[i + 1].p : s.length;
    const body = s.slice(marks[i].e, en).trim().replace(/^[。；; ]+|[。；; ]+$/g, '');
    if (body) out.push({ label: marks[i].label, text: body });
  }
  return out.length >= 2 ? out : null;
}

function briefHtml(briefs, limit) {
  const list = briefs || [];
  if (!list.length) return '—';
  const n = limit || 6;
  let html = list.slice(0, n).map(b => {
    const parts = [b.source, b.date, b.res].filter(Boolean);
    return '<span class="img-brief">' + esc(parts.join(' · ')) + '</span>';
  }).join('');
  if (list.length > n) html += '<span class="img-more">等 ' + list.length + ' 期</span>';
  return html;
}

/* ===== 物候信息：按 县代码 + 作物名 匹配，36 旬连续阶段合并为区间 ===== */
const DEK_LABELS = (() => {
  const out = [];
  for (let m = 1; m <= 12; m++) for (const p of ['上', '中', '下']) out.push(m + '月' + p + '旬');
  return out;
})();
const normCrop = s => String(s || '').replace(/[\s（）()、,，]/g, '').replace(/\d+$/, '');
/* 物候展示名：按归并映射表把原名映射到展示名（未收录的原名原样返回） */
const phenoDisp = s => (state.phenoMap && state.phenoMap[s]) || s;

function phenoFor(e) {
  const node = state.pheno[String(e.county_code || '')];
  if (!node || !node.crops) return null;
  const crops = node.crops;
  const cands = [e.crop_original, e.crop].concat(e.crop_categories || []).filter(Boolean);
  // 1. 原名精确
  for (const c of cands) if (crops[c]) return { name: phenoDisp(c), data: crops[c] };
  // 2. 归一化后精确（去空格/括号/尾部序号）
  for (const c of cands) {
    const nc = normCrop(c);
    for (const pc of Object.keys(crops)) if (normCrop(pc) === nc) return { name: phenoDisp(pc), data: crops[pc] };
  }
  // 3. 展示名归并后精确（如 冬小麦1/2 → 冬小麦、油菜籽 → 油菜）
  for (const c of cands) {
    const nc = normCrop(phenoDisp(c));
    for (const pc of Object.keys(crops)) if (normCrop(phenoDisp(pc)) === nc) return { name: phenoDisp(pc), data: crops[pc] };
  }
  // 4. 包含匹配（如“中稻和一季晚稻” ↔ “中稻/一季晚稻”）
  for (const c of cands) {
    const nc = normCrop(phenoDisp(c));
    for (const pc of Object.keys(crops)) {
      const npc = normCrop(phenoDisp(pc));
      if (npc.indexOf(nc) >= 0 || nc.indexOf(npc) >= 0) return { name: phenoDisp(pc), data: crops[pc] };
    }
  }
  return null;
}

function phenoStages(stages) {
  const arr = stages || [];
  const out = [];
  let i = 0;
  while (i < 36) {
    const v = String(arr[i] || '').trim();
    if (!v) { i++; continue; }
    let j = i;
    while (j + 1 < 36 && String(arr[j + 1] || '').trim() === v) j++;
    out.push({ stage: v, period: i === j ? DEK_LABELS[i] : DEK_LABELS[i] + ' — ' + DEK_LABELS[j] });
    i = j + 1;
  }
  return out;
}

function phenoHtml(e, preset) {
  const hit = preset !== undefined ? preset : phenoFor(e);
  if (!hit) return '<div class="pheno-block none">暂无该县该作物物候信息（物候库未收录该县或该作物）</div>';
  const stages = phenoStages(hit.data.stages);
  const area = hit.data.area;
  if (!stages.length) return '<div class="pheno-block none">该县该作物物候信息为空</div>';
  return '<div class="pheno-block">' +
    '<div class="pheno-head">物候信息 · ' + esc(hit.name) +
      (area !== '' && area != null ? '<span>种植面积 ' + esc(area) + ' 万亩</span>' : '') + '</div>' +
    '<div class="pheno-list">' + stages.map(s =>
      '<span class="pheno-item"><b>' + esc(s.stage) + '</b>' + esc(s.period) + '</span>').join('') +
    '</div></div>';
}

function card(e) {
  const name = e.county || countyName(e.county_code) || e.county_code;
  const cropLabel = e.data_type === 'image_only'
    ? '仅影像记录'
    : (e.crop_original || e.crop || '—');
  const phase = e.phase || '—';
  const shots = e.shots || [];
  const shotBriefs = e.shot_brief || [];
  const shotBands = e.shot_band || [];
  const briefs = (e.image_brief || []).slice().sort((a, b) =>
    String(a.date || '9999').localeCompare(String(b.date || '9999')));

  let media = '';
  if (shots.length) {
    // 同一位置(源表行同列内序号配对) = 一组；组内按日期升序
    const segs = parseFeatureSegs(e.feature);
    const groups = new Map();
    shots.forEach((p, i) => {
      const b = shotBriefs[i] || (e.image_brief || [])[i] || {};
      const gkey = (e.shot_group && e.shot_group[i]) || ('auto|' + (b.source || ''));
      if (!groups.has(gkey)) groups.set(gkey, { sources: [], items: [] });
      const g = groups.get(gkey);
      const source = b.source || '未标注星源';
      if (g.sources.indexOf(source) < 0) g.sources.push(source);
      const seg = segs && segs[i] ? segs[i] : null;
      const bandCombo = shotBands[i] || '';
      g.items.push({ path: p, date: b.date || '', source, res: b.res || '',
        band: seg ? seg.label : (bandCombo || ''), combo: bandCombo, note: seg ? seg.text : '' });
    });
    const rows = [...groups.entries()].map(([key, g]) => {
      g.items.sort((a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999')));
      const pm = String(key).match(/\|P(\d+)\|/);
      const combo0 = (g.items[0] && g.items[0].combo) || '';
      return { key, pos: pm ? Number(pm[1]) : null, combo0, ...g };
    }).sort((a, b) => {
      if (a.pos !== null && b.pos !== null && a.pos !== b.pos) return a.pos - b.pos;
      if (a.pos !== null && b.pos !== null && a.combo0 !== b.combo0) return a.combo0.localeCompare(b.combo0);
      const da = a.items[0].date || '9999';
      const db = b.items[0].date || '9999';
      return da.localeCompare(db) || a.key.localeCompare(b.key);
    });

    media = rows.map((g, gi) => {
      const times = g.items.map(it => it.date).filter(Boolean);
      const timeRange = times.length ? times[0] + ' → ' + times[times.length - 1] : phase;
      const resSet = [...new Set(g.items.map(it => it.res).filter(Boolean))];
      const bands = [...new Set(g.items.map(it => it.band).filter(Boolean))];
      const combos = [...new Set(g.items.map(it => it.combo).filter(Boolean))];
      const posText = g.pos !== null ? '地块' + (g.pos + 1) + ' · ' : '';
      const groupName = posText + (combos.length ? '[' + combos.join(' / ') + '] ' : '') +
        (g.items.length > 2
          ? '时序组（' + g.items.length + ' 期）'
          : '前后期对比组');
      return '<div class="shot-row"><div class="shot-row-label">' + esc(groupName) +
        ' · 作物：' + esc(cropLabel) +
        ' · 时间：' + esc(timeRange) +
        (bands.length ? ' · 波段：' + esc(bands.join(' / ')) : '') +
        ' · 星源：' + esc(g.sources.join(' / ')) +
        ' · 分辨率：' + esc(resSet.length ? resSet.join(' / ') : '未标注') +
        '（按日期升序）</div>' +
      '<div class="shots-grid" style="grid-template-columns:repeat(' +
        (g.items.length === 1 ? 2 : g.items.length) + ',minmax(0,1fr))">' + g.items.map((it, i) =>
        '<div class="shot-block">' +
        '<img loading="lazy" src="national/' + esc(it.path) + '" alt="截图示例">' +
        '<div class="shot-meta">' +
        '<div class="shot-seq">第 ' + (i + 1) + ' / ' + g.items.length + ' 期' +
          (it.band ? ' · ' + esc(it.band) : '') + '</div>' +
        '<div class="meta-line"><b>时相：</b>' + esc(it.date || phase) + '</div>' +
        '<div class="meta-line"><b>影像：</b>' + esc([it.source, it.date, it.res].filter(Boolean).join(' · ')) + '</div>' +
        (it.note ? '<div class="meta-line note"><b>说明：</b>' + esc(it.note) + '</div>' : '') +
        '</div></div>').join('') + '</div></div>';
    }).join('');
  } else {
    media = '<div class="meta-block">' +
      '<div class="meta-line"><b>时相：</b>' + esc(phase) + '</div>' +
      '<div class="meta-line"><b>影像：</b>' + briefHtml(briefs, 6) + '</div>' +
      '</div>';
  }

  const phenoHit = phenoFor(e);
  const phenoName = phenoHit ? phenoHit.name : cropLabel;
  return '<article class="card" data-code="' + esc(e.county_code) + '" data-crop="' + esc(cropLabel) + '" data-pheno="' + esc(phenoName) + '">' +
    '<div class="card-title"><span class="county-title">' + esc(name) + '（' + esc(e.county_code) + '）</span>' +
    '<span class="crop-tag">' + esc(cropLabel) + '</span></div>' +
    media +
    '<div class="desc-block"><b>解译说明</b><div>' + esc(e.feature || '—') + '</div></div>' +
    phenoHtml(e, phenoHit) +
    '</article>';
}

/* ===== 物候日历（地图下方）：横轴12月、纵轴作物，生育期色块；与右侧卡片双向高亮 ===== */
const STAGE_COLORS = [
  [/播种|播期|育秧|育苗/, '#6b4f2a'],
  [/出苗|幼苗|苗期|返青|成活/, '#2e7d32'],
  [/分蘖|拔节|孕穗|长叶|旺长/, '#4a9e4a'],
  [/抽穗|扬花|开花|抽雄|吐丝|抽丝|现蕾/, '#c9a227'],
  [/灌浆|结实|乳熟|蜡熟|结荚|膨大|角果/, '#d98324'],
  [/成熟|完熟|收获|采收|枯黄/, '#a33b2a']
];
function stageColor(s) {
  s = String(s || '');
  if (!s.trim()) return 'transparent';
  for (const [re, col] of STAGE_COLORS) if (re.test(s)) return col;
  return '#3f7d9e';
}

/* 物候日历展示口径：
 * - 全国/省/市：仅 9 类主要农作物，按覆盖县数聚合；
 * - 下钻到具体县：展示该县物候库全部作物（归并后），主作物置顶，其他品种按名称排序。 */
const MAIN_CROPS = ['冬小麦', '春小麦', '春玉米', '夏玉米', '早稻',
  '中稻和一季晚稻', '双季晚稻', '大豆', '油菜'];

function phenoScope() {
  const isCounty = state.level === 'county' && state.currentCounty;
  if (isCounty) {
    const code = state.currentCounty;
    const node = state.pheno[code];
    if (!node || !node.crops) return [];
    // 按展示名归并去重，同名取面积较大者作为代表
    const byDisp = new Map();
    for (const raw of Object.keys(node.crops)) {
      const d = phenoDisp(raw);
      const prev = byDisp.get(d);
      if (!prev || (parseFloat(node.crops[raw].area) || 0) > (parseFloat(prev.area) || 0)) {
        byDisp.set(d, node.crops[raw]);
      }
    }
    const rows = [...byDisp].map(([crop, data]) => ({
      code, cname: node.name || countyName(code), crop, data, n: 1
    }));
    rows.sort((a, b) => {
      const ia = MAIN_CROPS.indexOf(a.crop), ib = MAIN_CROPS.indexOf(b.crop);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return a.crop.localeCompare(b.crop, 'zh');
    });
    return rows;
  }

  // 全国/省/市：仅九类主作物，从物候库按区域覆盖县数聚合
  const codes = new Set((baseScopeEntries()).map(e => String(e.county_code || '')));
  const agg = new Map();
  for (const code of codes) {
    const node = state.pheno[code];
    if (!node || !node.crops) continue;
    for (const raw of Object.keys(node.crops)) {
      const d = phenoDisp(raw);
      if (MAIN_CROPS.indexOf(d) < 0) continue;
      if (!agg.has(d)) agg.set(d, { counties: new Set(), data: node.crops[raw] });
      agg.get(d).counties.add(code);
    }
  }
  return MAIN_CROPS.filter(c => agg.has(c)).map(c => ({
    code: '', cname: agg.get(c).counties.size + ' 县', crop: c,
    data: agg.get(c).data, n: agg.get(c).counties.size
  }));
}

function renderPhenoCalendar() {
  const box = $('pheno-body');
  if (!box) return;
  const scope = $('pheno-scope');
  const rows = phenoScope();
  if (scope) scope.textContent = state.currentAreaName + ' · ' + rows.length + ' 种作物';
  if (!rows.length) {
    box.innerHTML = '<div class="pheno-empty">当前区域暂无可展示的物候信息<br>物候库覆盖 2693 县 / 17784 条作物记录</div>';
    return;
  }
  const months = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
  let html = '<div class="pc-legend">' +
    [['播种', '#6b4f2a'], ['苗期', '#2e7d32'], ['分蘖拔节', '#4a9e4a'], ['抽穗开花', '#c9a227'], ['灌浆成熟', '#d98324'], ['收获', '#a33b2a']]
      .map(([t, c]) => '<span><i style="background:' + c + '"></i>' + t + '</span>').join('') + '</div>';
  html += '<div class="pc-months">' + months.map(m => '<span>' + m + '</span>').join('') + '</div>';
  html += '<div class="pc-dekad-row">' + months.map(() =>
    '<span class="pc-dekad-month"><i>上</i><i>中</i><i>下</i></span>').join('') + '</div>';
  for (const r of rows) {
    const stages = r.data.stages || [];
    const cells = months.map((_, m) => {
      const segs = [0, 1, 2].map(k => {
        const v = String(stages[m * 3 + k] || '').trim();
        return '<div class="pc-seg" style="flex:1;background:' + stageColor(v) + '" data-tip="' + esc((m + 1) + '月' + ['上', '中', '下'][k] + '旬：' + (v || '无')) + '"></div>';
      }).join('');
      return '<div class="pc-cell" style="display:flex;flex-direction:row;gap:1px">' + segs + '</div>';
    }).join('');
    const key = r.code + '|' + r.crop;
    html += '<div class="pc-row" data-key="' + esc(key) + '" data-code="' + esc(r.code) + '" data-crop="' + esc(r.crop) + '">' +
      '<span class="pc-label" title="' + esc(r.crop + '（' + r.cname + '）') + '">' + esc(r.crop) + '</span>' +
      '<div class="pc-track">' + cells + '</div></div>';
  }
  box.innerHTML = html;
}

/* 联动高亮：右侧卡片 <-> 左侧物候行
 * 县级日历行带县代码，按「县+物候作物名」精确匹配；
 * 全国/省/市级日历行是聚合行（无县代码），按「物候作物名」匹配全部同作物卡片。 */
function matchRow(row, code, crop) {
  const rc = row.getAttribute('data-code') || '';
  const rk = row.getAttribute('data-crop') || '';
  if (rc) return rc === String(code) && rk === String(crop);
  return rk === String(crop);
}
function highlightPheno(code, crop, on) {
  document.querySelectorAll('#pheno-body .pc-row').forEach(row => {
    if (matchRow(row, code, crop)) row.classList.toggle('hl', on);
  });
}
function highlightCards(code, crop, on) {
  document.querySelectorAll('#knowledge .card').forEach(card => {
    const cCrop = card.getAttribute('data-pheno') || card.getAttribute('data-crop') || '';
    if (code && card.getAttribute('data-code') !== String(code)) return;
    if (cCrop === String(crop)) card.classList.toggle('hl-card', on);
  });
}

/* 物候色块悬停提示：显示 作物 + 旬别 + 物候阶段 */
function ensurePhenoTip() {
  let t = $('pheno-tip');
  if (!t) {
    t = document.createElement('div');
    t.id = 'pheno-tip';
    t.className = 'pheno-tip';
    document.body.appendChild(t);
  }
  return t;
}
function showPhenoTip(seg, row) {
  const tip = ensurePhenoTip();
  const crop = row ? (row.getAttribute('data-crop') || '') : '';
  const when = seg.getAttribute('data-tip') || '';
  tip.innerHTML = (crop ? '<b>' + esc(crop) + '</b>' : '') + esc(when);
  tip.style.display = 'block';
}
function movePhenoTip(ev) {
  const tip = $('pheno-tip');
  if (!tip || tip.style.display !== 'block') return;
  const x = Math.min(window.innerWidth - tip.offsetWidth - 8, ev.clientX + 12);
  const y = Math.max(8, ev.clientY - tip.offsetHeight - 10);
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
}
function hidePhenoTip() {
  const tip = $('pheno-tip');
  if (tip) tip.style.display = 'none';
}

function bindPhenoUI() {
  const box = $('pheno-body');
  const panel = $('pheno-panel');
  const toggle = $('pheno-toggle');
  const resizer = $('pheno-resizer');
  if (toggle) toggle.addEventListener('click', () => {
    panel.classList.toggle('collapsed');
    toggle.textContent = panel.classList.contains('collapsed') ? '展开' : '收起';
    setTimeout(() => state.map.invalidateSize(), 60);
  });
  if (resizer && panel) {
    let dragging = false, startY = 0, startH = 0;
    resizer.addEventListener('mousedown', e => {
      dragging = true; startY = e.clientY; startH = panel.offsetHeight;
      e.preventDefault();
    });
    window.addEventListener('mousemove', e => {
      if (!dragging) return;
      const h = Math.max(34, Math.min(window.innerHeight * 0.7, startH + (startY - e.clientY)));
      panel.style.height = h + 'px';
      panel.style.minHeight = h + 'px';
      state.map.invalidateSize();
    });
    window.addEventListener('mouseup', () => { dragging = false; });
  }
  if (box) {
    box.addEventListener('mouseover', ev => {
      const row = ev.target.closest('.pc-row');
      if (row) highlightCards(row.getAttribute('data-code'), row.getAttribute('data-crop'), true);
      const seg = ev.target.closest('.pc-seg');
      if (seg) showPhenoTip(seg, row);
    });
    box.addEventListener('mousemove', ev => {
      const seg = ev.target.closest('.pc-seg');
      if (seg) movePhenoTip(ev);
    });
    box.addEventListener('mouseout', ev => {
      const row = ev.target.closest('.pc-row');
      if (row) highlightCards(row.getAttribute('data-code'), row.getAttribute('data-crop'), false);
      if (ev.target.closest('.pc-seg')) hidePhenoTip();
    });
  }
  const knowledge = $('knowledge');
  if (knowledge) {
    knowledge.addEventListener('mouseover', ev => {
      const card = ev.target.closest('.card');
      if (card) highlightPheno(card.getAttribute('data-code'), card.getAttribute('data-pheno') || card.getAttribute('data-crop'), true);
    });
    knowledge.addEventListener('mouseout', ev => {
      const card = ev.target.closest('.card');
      if (card) highlightPheno(card.getAttribute('data-code'), card.getAttribute('data-pheno') || card.getAttribute('data-crop'), false);
    });
  }
}

function refreshMapStyle() {
  for (const k of ['prov', 'city', 'county']) {
    state.layers[k].eachLayer(l => {
      if (!l.setStyle || !l.feature) return;
      const c = codeFromFeature(l.feature);
      const selected = c === state.currentCounty;
      l.setStyle({
        fillColor: coverageColor(c),
        weight: selected ? 3 : (k === 'prov' ? 1.2 : 0.9),
        color: selected ? '#ff4757' : '#fff',
        fillOpacity: selected ? 0.92 : 0.78
      });
    });
  }
}

$('knowledge').addEventListener('click', ev => {
  if (ev.target.tagName === 'IMG') {
    $('lightbox-img').src = ev.target.src;
    $('lightbox').style.display = 'flex';
  }
});
$('lightbox').addEventListener('click', () => { $('lightbox').style.display = 'none'; });

init();
