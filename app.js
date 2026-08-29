/* ============================================================
   Aptronix Service Command Center — merged WIP dashboard
   Single shared dataset, client-side filtering, 15 sections.
   ============================================================ */

const DATA = JSON.parse(document.getElementById('master-data').textContent);
const CHARTS = {}; // id -> Chart.js instance, destroyed+recreated on re-render

// ---------- lookups ----------
const centreInfo = new Map(DATA.centres.map(c => [c.Centre, c]));
const periodInfo = new Map(DATA.monthly.map(m => [m.Period, { FY: m.FY, FQ: m.FQ }]));
const ALL_PERIODS = DATA.meta.periods.slice().sort();
const ALL_STATES = [...new Set(DATA.centres.map(c => c.State))].sort();
const ALL_ARMS = [...new Set(DATA.centres.map(c => c.ARM))].sort();
const ALL_LOCTYPES = [...new Set(DATA.centres.map(c => c.LocationType))].sort();
const ALL_FYS = [...new Set(DATA.monthly.map(m => m.FY))].sort();

function monthLabel(period) {
  const [y, m] = period.split('-');
  const d = new Date(parseInt(y), parseInt(m) - 1, 1);
  return d.toLocaleString('en-US', { month: 'short', year: '2-digit' });
}

// ---------- formatting ----------
const fmtCr = n => (n == null || isNaN(n)) ? '—' : '₹' + (n / 1e7).toFixed(2) + 'Cr';
const fmtL = n => (n == null || isNaN(n)) ? '—' : '₹' + (n / 1e5).toFixed(1) + 'L';
const fmtINR = n => {
  if (n == null || isNaN(n)) return '—';
  if (Math.abs(n) >= 1e7) return fmtCr(n);
  if (Math.abs(n) >= 1e5) return fmtL(n);
  return '₹' + Math.round(n).toLocaleString('en-IN');
};
const fmtPct = (n, d = 1) => (n == null || isNaN(n)) ? '—' : n.toFixed(d) + '%';
const fmtNum = n => (n == null || isNaN(n)) ? '—' : Math.round(n).toLocaleString('en-IN');
const deltaClass = n => n > 0.5 ? 'up' : (n < -0.5 ? 'down' : 'flat');
const deltaArrow = n => n > 0.5 ? '▲' : (n < -0.5 ? '▼' : '·');
const pctDelta = (cur, prev) => (prev == null || prev === 0) ? null : ((cur - prev) / Math.abs(prev)) * 100;

// ---------- filter state ----------
const state = { fy: 'all', q: 'all', month: 'all', from: '', to: '', loctype: 'all', st: 'all', arm: 'all' };

function filteredPeriods() {
  let periods = ALL_PERIODS.slice();
  if (state.fy !== 'all') periods = periods.filter(p => periodInfo.get(p)?.FY === state.fy);
  if (state.q !== 'all') periods = periods.filter(p => periodInfo.get(p)?.FQ.endsWith('Q' + state.q));
  if (state.month !== 'all') periods = periods.filter(p => p === state.month);
  if (state.from) periods = periods.filter(p => p >= state.from.slice(0, 7));
  if (state.to) periods = periods.filter(p => p <= state.to.slice(0, 7));
  return periods;
}

function filteredCentreSet() {
  let centres = DATA.centres;
  if (state.loctype !== 'all') centres = centres.filter(c => c.LocationType === state.loctype);
  if (state.st !== 'all') centres = centres.filter(c => c.State === state.st);
  if (state.arm !== 'all') centres = centres.filter(c => c.ARM === state.arm);
  return new Set(centres.map(c => c.Centre));
}

// previous window of equal length immediately preceding the filtered period set (for deltas)
function priorPeriods(currentPeriods) {
  if (!currentPeriods.length) return [];
  const idx0 = ALL_PERIODS.indexOf(currentPeriods[0]);
  const n = currentPeriods.length;
  const start = Math.max(0, idx0 - n);
  return ALL_PERIODS.slice(start, idx0);
}

function sumRevGP(rows, periodSet, centreSet, pk = 'Period', ck = 'Centre') {
  let rev = 0, gp = 0;
  for (const r of rows) {
    if (periodSet.has(r[pk]) && (ck === null || centreSet.has(r[ck]))) { rev += r.Revenue || 0; gp += r.GP || 0; }
  }
  return { rev, gp, gpPct: rev ? (gp / rev * 100) : null };
}

function exactDayRevGP(fromISO, toISO) {
  let rev = 0, gp = 0;
  for (const d of DATA.daily) {
    if (d.Date >= fromISO && d.Date <= toISO) { rev += d.Revenue || 0; gp += d.GP || 0; }
  }
  return { rev, gp };
}

function currentKPIs() {
  const periods = filteredPeriods();
  const pSet = new Set(periods);
  const cSet = filteredCentreSet();
  let cur;
  if (state.from && state.to && state.loctype === 'all' && state.st === 'all' && state.arm === 'all') {
    cur = exactDayRevGP(state.from, state.to);
    cur.gpPct = cur.rev ? cur.gp / cur.rev * 100 : null;
  } else {
    cur = sumRevGP(DATA.by_centre, pSet, cSet);
  }
  const prevPeriods = priorPeriods(periods);
  const prev = sumRevGP(DATA.by_centre, new Set(prevPeriods), cSet);
  return { periods, cur, prev, revDelta: pctDelta(cur.rev, prev.rev), gpDelta: pctDelta(cur.gp, prev.gp) };
}

// ---------- MoM / QoQ / YoY badges for KPI cards ----------
// Anchored on the latest period within the current filter selection (or the latest
// period overall when no period filter is set); always uses location-filtered history
// so the badges stay meaningful even when a narrow period filter is applied.
function growthAnchorPeriod() {
  const filtered = filteredPeriods();
  return filtered.length ? filtered[filtered.length - 1] : ALL_PERIODS[ALL_PERIODS.length - 1];
}

function buildValueMap(seriesArr, key) {
  const m = new Map();
  seriesArr.forEach(s => m.set(s.Period, s[key]));
  return m;
}

function growthTriplet(valueMap) {
  const anchor = growthAnchorPeriod();
  const idx = ALL_PERIODS.indexOf(anchor);
  if (idx < 0) return { mom: null, qoq: null, yoy: null };
  const cur = valueMap.get(anchor) || 0;
  const mom = idx > 0 ? pctDelta(cur, valueMap.get(ALL_PERIODS[idx - 1]) || 0) : null;
  const yoy = idx >= 12 ? pctDelta(cur, valueMap.get(ALL_PERIODS[idx - 12]) || 0) : null;
  const fqMap = new Map();
  for (const p of ALL_PERIODS) { const fq = periodInfo.get(p)?.FQ; if (!fq) continue; fqMap.set(fq, (fqMap.get(fq) || 0) + (valueMap.get(p) || 0)); }
  const fqArr = [...fqMap.entries()];
  const curFQ = periodInfo.get(anchor)?.FQ;
  const fqIdx = fqArr.findIndex(f => f[0] === curFQ);
  const qoq = fqIdx > 0 ? pctDelta(fqArr[fqIdx][1], fqArr[fqIdx - 1][1]) : null;
  return { mom, qoq, yoy };
}

function revenueGrowth() { return growthTriplet(buildValueMap(monthlySeriesFiltered(), 'Revenue')); }
function gpGrowth() { return growthTriplet(buildValueMap(monthlySeriesFiltered(), 'GP')); }
function csatGrowth() {
  const cSet = filteredCentreSet();
  const map = new Map(); // period -> [values]
  for (const r of DATA.csat_actual) { if (!cSet.has(r.Centre)) continue; if (!map.has(r.Period)) map.set(r.Period, []); map.get(r.Period).push(r.CSAT); }
  const valueMap = new Map();
  for (const [p, vals] of map.entries()) valueMap.set(p, vals.reduce((a, b) => a + b, 0) / vals.length);
  return growthTriplet(valueMap);
}

function fmtActivePill() {
  const bits = [];
  if (state.month !== 'all') bits.push(monthLabel(state.month));
  else if (state.fy !== 'all' || state.q !== 'all') bits.push([state.fy !== 'all' ? state.fy : '', state.q !== 'all' ? 'Q' + state.q : ''].filter(Boolean).join(' '));
  if (state.from || state.to) bits.push(`${state.from || '…'} → ${state.to || '…'}`);
  const periodTxt = bits.length ? bits.join(' · ') : 'All periods';
  const locBits = [];
  if (state.loctype !== 'all') locBits.push(state.loctype);
  if (state.st !== 'all') locBits.push(state.st);
  if (state.arm !== 'all') locBits.push(state.arm);
  const locTxt = locBits.length ? locBits.join(' · ') : 'All locations';
  return `${periodTxt} · ${locTxt}`;
}

// ---------- tiny sparkline (inline SVG, no Chart.js dependency) ----------
function sparkSVG(values, w = 120, h = 26, color = '#2563eb') {
  if (!values.length) return '';
  const min = Math.min(...values), max = Math.max(...values);
  const range = (max - min) || 1;
  const step = w / Math.max(1, values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - ((v - min) / range) * h).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

// ---------- Chart.js helpers ----------
const CHART_COLORS = ['#2563eb', '#0ea5a0', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#be185d', '#65a30d', '#4f46e5', '#c2410c'];
function primeChartDefaults() {
  if (typeof Chart === 'undefined') return;
  Chart.defaults.font.family = "-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Arial,sans-serif";
  Chart.defaults.font.size = 11;
  Chart.defaults.color = '#5b6478';
}
primeChartDefaults();
document.addEventListener('chartjs-ready', () => { primeChartDefaults(); renderActive(); });

function mkChart(canvasId, config) {
  const el = document.getElementById(canvasId);
  if (!el) return;
  if (typeof Chart === 'undefined') {
    el.replaceWith(Object.assign(document.createElement('div'), { className: 'empty-state', textContent: 'Chart library loading…' }));
    return;
  }
  if (CHARTS[canvasId]) { CHARTS[canvasId].destroy(); }
  CHARTS[canvasId] = new Chart(el.getContext('2d'), config);
}

function lineConfig(labels, datasets, opts = {}) {
  return {
    type: 'line',
    data: { labels, datasets: datasets.map((d, i) => ({
      label: d.label, data: d.data, borderColor: d.color || CHART_COLORS[i % CHART_COLORS.length],
      backgroundColor: (d.color || CHART_COLORS[i % CHART_COLORS.length]) + '1a',
      fill: d.fill !== undefined ? d.fill : false, tension: .35, pointRadius: 2, pointHoverRadius: 4, borderWidth: 2,
      yAxisID: d.yAxisID || 'y'
    })) },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: datasets.length > 1, position: 'top', align: 'end', labels: { boxWidth: 10, usePointStyle: true } } },
      scales: { x: { grid: { display: false } }, y: { grid: { color: '#edf0f6' }, ...(opts.yFmt ? { ticks: { callback: opts.yFmt } } : {}) },
        ...(opts.y2 ? { y1: { position: 'right', grid: { display: false }, ticks: opts.y2Fmt ? { callback: opts.y2Fmt } : {} } } : {}) },
      ...opts.extra
    }
  };
}

function barConfig(labels, datasets, opts = {}) {
  return {
    type: 'bar',
    data: { labels, datasets: datasets.map((d, i) => ({ label: d.label, data: d.data, backgroundColor: d.color || CHART_COLORS[i % CHART_COLORS.length], borderRadius: 4, maxBarThickness: 34 })) },
    options: {
      responsive: true, maintainAspectRatio: false,
      indexAxis: opts.horizontal ? 'y' : 'x',
      plugins: { legend: { display: datasets.length > 1, position: 'top', align: 'end', labels: { boxWidth: 10, usePointStyle: true } } },
      scales: { x: { grid: { display: !opts.horizontal ? false : true }, ticks: opts.xFmt ? { callback: opts.xFmt } : {} },
        y: { grid: { display: opts.horizontal ? false : true, color: '#edf0f6' }, ticks: opts.yFmt ? { callback: opts.yFmt } : {} } },
      ...opts.extra
    }
  };
}

function doughnutConfig(labels, values, opts = {}) {
  return {
    type: 'doughnut',
    data: { labels, datasets: [{ data: values, backgroundColor: CHART_COLORS, borderWidth: 2, borderColor: '#fff' }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: '62%',
      plugins: { legend: { position: 'right', labels: { boxWidth: 10, usePointStyle: true, font: { size: 10.5 } } } } }
  };
}

// ---------- generic aggregation over rows carrying Period+Centre ----------
function aggregateBy(rows, dimKey, periodSet, centreSet) {
  const map = new Map();
  for (const r of rows) {
    if (!periodSet.has(r.Period) || !centreSet.has(r.Centre)) continue;
    const key = r[dimKey];
    if (key == null || key === '') continue;
    if (!map.has(key)) map.set(key, { rev: 0, gp: 0 });
    const o = map.get(key);
    o.rev += r.Revenue || 0; o.gp += r.GP || 0;
  }
  return map;
}

function topN(map, n = 10, by = 'rev') {
  return [...map.entries()].sort((a, b) => b[1][by] - a[1][by]).slice(0, n);
}

// full-history monthly series honoring location filters only (used for trend/growth/forecast)
function monthlySeriesFiltered() {
  const cSet = filteredCentreSet();
  const map = new Map();
  for (const r of DATA.by_centre) {
    if (!cSet.has(r.Centre)) continue;
    if (!map.has(r.Period)) map.set(r.Period, { rev: 0, gp: 0 });
    const o = map.get(r.Period); o.rev += r.Revenue || 0; o.gp += r.GP || 0;
  }
  return ALL_PERIODS.map(p => ({ Period: p, Revenue: (map.get(p) || {}).rev || 0, GP: (map.get(p) || {}).gp || 0 }));
}

// centre-level rows honoring current filters (period + location)
function filteredCentreRows() {
  const pSet = new Set(filteredPeriods());
  const cSet = filteredCentreSet();
  const out = new Map(); // Centre -> {rev,gp,State,ARM,LocationType}
  for (const r of DATA.by_centre) {
    if (!pSet.has(r.Period) || !cSet.has(r.Centre)) continue;
    if (!out.has(r.Centre)) out.set(r.Centre, { rev: 0, gp: 0, State: r.State, ARM: r.ARM, LocationType: r.LocationType });
    const o = out.get(r.Centre); o.rev += r.Revenue || 0; o.gp += r.GP || 0;
  }
  return out;
}

function linregForecast(values, nAhead = 3) {
  const n = values.length;
  if (n < 3) return { values: [], lower: [], upper: [] };
  const xs = values.map((_, i) => i);
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = values.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - meanX) * (values[i] - meanY); den += (xs[i] - meanX) ** 2; }
  const slope = den ? num / den : 0;
  const intercept = meanY - slope * meanX;
  const resid = values.map((v, i) => v - (slope * i + intercept));
  const rmse = Math.sqrt(resid.reduce((a, b) => a + b * b, 0) / n);
  const fVals = [], lower = [], upper = [];
  for (let i = 0; i < nAhead; i++) {
    const x = n + i;
    const y = slope * x + intercept;
    fVals.push(Math.max(0, y));
    lower.push(Math.max(0, y - 1.28 * rmse));
    upper.push(y + 1.28 * rmse);
  }
  return { values: fVals, lower, upper };
}

// ============================================================
// PAGE RENDERERS
// ============================================================

function kpiCard(label, val, growth, sparkVals, color) {
  const badge = (lbl, v) => v == null
    ? `<span class="gbadge">${lbl} —</span>`
    : `<span class="gbadge ${deltaClass(v)}">${lbl} ${deltaArrow(v)}${Math.abs(v).toFixed(1)}%</span>`;
  return `<div class="kpi-card">
    <div class="lbl">${label}</div>
    <div class="val">${val}</div>
    ${growth ? `<div class="kpi-deltas">${badge('MoM', growth.mom)}${badge('QoQ', growth.qoq)}${badge('YoY', growth.yoy)}</div>` : ''}
    ${sparkVals ? `<div class="spark">${sparkSVG(sparkVals, 100, 24, color)}</div>` : ''}
  </div>`;
}

function gpCaveatBanner() {
  return `<div class="caveat-banner">⚠ GP figures use an approximate correction factor (×${DATA.meta.gp_correction_factor}) reused from a prior period, since this data export has no GP-actuals sheet to derive it fresh. Treat GP as indicative until a fresh GP sheet is supplied.</div>`;
}

function renderExec() {
  const { periods, cur, prev, revDelta, gpDelta } = currentKPIs();
  const series = monthlySeriesFiltered().slice(-12);
  const revSpark = series.map(s => s.rev !== undefined ? s.rev : s.Revenue);
  const cRows = filteredCentreRows();
  const centreArr = [...cRows.entries()].map(([name, v]) => ({ name, ...v }));
  const topGrowers = [...centreArr].sort((a, b) => b.rev - a.rev).slice(0, 5);
  const avgGpPct = cur.rev ? (cur.gp / cur.rev * 100) : null;

  // rule-based alerts
  const alerts = [];
  if (revDelta != null && revDelta < -5) alerts.push({ sev: 'crit', title: 'Revenue decline', txt: `Revenue is down ${Math.abs(revDelta).toFixed(1)}% vs the prior comparable period.` });
  if (gpDelta != null && gpDelta < -5) alerts.push({ sev: 'crit', title: 'GP decline', txt: `Gross profit is down ${Math.abs(gpDelta).toFixed(1)}% vs the prior comparable period.` });
  if (revDelta != null && revDelta > 0 && gpDelta != null && gpDelta < 0) alerts.push({ sev: 'warn', title: 'Revenue↑ but GP↓ divergence', txt: 'Revenue is growing while gross profit is not keeping pace — check discounting/part mix.' });
  const lowGp = centreArr.filter(c => c.rev > 0 && (c.gp / c.rev * 100) < 20);
  if (lowGp.length) alerts.push({ sev: 'warn', title: `${lowGp.length} centre(s) below 20% GP margin`, txt: lowGp.slice(0, 4).map(c => c.name).join(', ') + (lowGp.length > 4 ? '…' : '') });
  if (!alerts.length) alerts.push({ sev: 'good', title: 'No critical exceptions', txt: 'Revenue and GP are tracking within normal ranges for the selected filters.' });

  const summary = `Across ${periods.length || 'all'} selected month(s), the network posted ${fmtCr(cur.rev)} in revenue at ${fmtPct(avgGpPct)} gross margin` +
    (revDelta != null ? `, ${revDelta >= 0 ? 'up' : 'down'} ${Math.abs(revDelta).toFixed(1)}% versus the prior comparable window` : '') + `. ` +
    (topGrowers.length ? `${topGrowers[0].name} leads contribution at ${fmtCr(topGrowers[0].rev)}. ` : '') +
    (lowGp.length ? `${lowGp.length} centre(s) are currently running below a 20% margin and may need attention.` : 'All centres are holding healthy margins.');

  document.getElementById('content').innerHTML = `
    <div class="page-title">Executive Overview</div>
    <div class="page-sub">Command center summary for the currently selected filters</div>
    ${gpCaveatBanner()}
    <div class="hero"><h3>AI Executive Summary</h3><p>${summary}</p></div>
    <div class="section-label">Key Metrics</div>
    <div class="kpi-grid">
      ${kpiCard('Revenue', fmtCr(cur.rev), revenueGrowth(), revSpark, '#2563eb')}
      ${kpiCard('Gross Profit', fmtCr(cur.gp), gpGrowth(), series.map(s => s.gp !== undefined ? s.gp : s.GP), '#0ea5a0')}
      ${kpiCard('GP Margin', fmtPct(avgGpPct), null, null)}
      ${kpiCard('Active Centres', fmtNum(centreArr.length), null, null)}
      ${kpiCard('Top Centre', topGrowers[0] ? topGrowers[0].name : '—', null, null)}
      ${kpiCard('Avg Revenue / Centre', fmtCr(centreArr.length ? cur.rev / centreArr.length : null), null, null)}
    </div>
    <div class="section-label">Trend &amp; Alerts</div>
    <div class="grid2">
      <div class="card"><h3>Revenue &amp; GP — last 12 months <span class="sub">(location filters applied)</span></h3><div class="chart-wrap"><canvas id="c_exec_trend"></canvas></div></div>
      <div class="card"><h3>Executive Alerts</h3>${alerts.map(a => `<div class="alert-item ${a.sev}"><div class="dot"></div><div class="txt"><b>${a.title}</b>${a.txt}</div></div>`).join('')}</div>
    </div>
    <div class="section-label">Top Centres (selected period)</div>
    <div class="card">
      <div class="tbl-wrap"><table><thead><tr><th>Centre</th><th>State</th><th>ARM</th><th class="num">Revenue</th><th class="num">GP%</th></tr></thead><tbody>
      ${topGrowers.map(c => `<tr><td>${c.name}</td><td>${c.State}</td><td>${c.ARM}</td><td class="num">${fmtCr(c.rev)}</td><td class="num">${fmtPct(c.rev ? c.gp / c.rev * 100 : null)}</td></tr>`).join('')}
      </tbody></table></div>
    </div>
    <div class="footer-note">${DATA.meta.generated_note} · Data through ${ALL_PERIODS[ALL_PERIODS.length - 1]}</div>
  `;
  const last12 = monthlySeriesFiltered().slice(-12);
  mkChart('c_exec_trend', lineConfig(last12.map(s => monthLabel(s.Period)), [
    { label: 'Revenue', data: last12.map(s => s.Revenue), color: '#2563eb' },
    { label: 'GP', data: last12.map(s => s.GP), color: '#0ea5a0' }
  ], { yFmt: v => fmtL(v) }));
}

function renderRevenue() {
  const pSet = new Set(filteredPeriods());
  const cSet = filteredCentreSet();
  const series = monthlySeriesFiltered();
  const shown = state.month !== 'all' || state.fy !== 'all' || state.q !== 'all' || state.from
    ? series.filter(s => pSet.has(s.Period)) : series.slice(-18);
  const buMap = aggregateBy(DATA.by_bu, 'Business Unit', pSet, cSet);
  const itemMap = new Map();
  for (const r of DATA.by_item) { if (!pSet.has(r.Period) || !cSet.has(r.Centre)) continue; itemMap.set(r.Item_Name, (itemMap.get(r.Item_Name) || 0) + (r.Revenue || 0)); }
  const topItems = [...itemMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const stateMap = aggregateBy(DATA.by_centre, 'State', pSet, cSet);
  const { cur } = currentKPIs();

  document.getElementById('content').innerHTML = `
    <div class="page-title">Revenue Analytics</div>
    <div class="page-sub">Revenue trend, contribution mix and top items for the selected filters</div>
    <div class="kpi-grid">
      ${kpiCard('Total Revenue', fmtCr(cur.rev), revenueGrowth(), series.slice(-12).map(s => s.Revenue), '#2563eb')}
      ${kpiCard('Business Units', fmtNum(buMap.size), null, null)}
      ${kpiCard('States Covered', fmtNum(stateMap.size), null, null)}
      ${kpiCard('Avg Monthly Revenue', fmtCr(shown.length ? shown.reduce((a, s) => a + s.Revenue, 0) / shown.length : null), null, null)}
    </div>
    <div class="section-label">Trend</div>
    <div class="card"><h3>Monthly Revenue</h3><div class="chart-wrap"><canvas id="c_rev_trend"></canvas></div></div>
    <div class="section-label">Contribution</div>
    <div class="grid2">
      <div class="card"><h3>Revenue by Business Unit</h3><div class="chart-wrap"><canvas id="c_rev_bu"></canvas></div></div>
      <div class="card"><h3>Revenue by State</h3><div class="chart-wrap"><canvas id="c_rev_state"></canvas></div></div>
    </div>
    <div class="section-label">Top Items</div>
    <div class="card">
      <h3>Top Item_Name by Revenue</h3>
      <div class="tbl-wrap"><table><thead><tr><th>#</th><th>Item</th><th class="num">Revenue</th></tr></thead><tbody>
      ${topItems.map((r, i) => `<tr><td>${i + 1}</td><td>${r[0]}</td><td class="num">${fmtINR(r[1])}</td></tr>`).join('')}
      </tbody></table></div>
    </div>
  `;
  mkChart('c_rev_trend', lineConfig(shown.map(s => monthLabel(s.Period)), [{ label: 'Revenue', data: shown.map(s => s.Revenue), color: '#2563eb', fill: true }], { yFmt: v => fmtL(v) }));
  const buTop = topN(buMap, 8);
  mkChart('c_rev_bu', barConfig(buTop.map(b => b[0]), [{ label: 'Revenue', data: buTop.map(b => b[1].rev), color: '#2563eb' }], { horizontal: true, xFmt: v => fmtL(v) }));
  const stTop = topN(stateMap, 8);
  mkChart('c_rev_state', doughnutConfig(stTop.map(s => s[0]), stTop.map(s => s[1].rev)));
}

function renderGP() {
  const pSet = new Set(filteredPeriods());
  const cSet = filteredCentreSet();
  const series = monthlySeriesFiltered();
  const shown = state.month !== 'all' || state.fy !== 'all' || state.q !== 'all' || state.from
    ? series.filter(s => pSet.has(s.Period)) : series.slice(-18);
  const cRows = filteredCentreRows();
  const centreArr = [...cRows.entries()].map(([name, v]) => ({ name, gpPct: v.rev ? v.gp / v.rev * 100 : 0, ...v })).sort((a, b) => b.gpPct - a.gpPct);
  const { cur } = currentKPIs();
  const avgGp = cur.rev ? cur.gp / cur.rev * 100 : null;

  document.getElementById('content').innerHTML = `
    <div class="page-title">GP Analytics</div>
    <div class="page-sub">Gross profit trend and margin distribution across centres</div>
    ${gpCaveatBanner()}
    <div class="kpi-grid">
      ${kpiCard('Total GP', fmtCr(cur.gp), gpGrowth(), series.slice(-12).map(s => s.GP), '#0ea5a0')}
      ${kpiCard('GP Margin', fmtPct(avgGp), null, null)}
      ${kpiCard('Best Margin Centre', centreArr[0] ? centreArr[0].name : '—', null, null)}
      ${kpiCard('Weakest Margin Centre', centreArr.length ? centreArr[centreArr.length - 1].name : '—', null, null)}
    </div>
    <div class="section-label">Trend</div>
    <div class="card"><h3>GP &amp; GP% Trend</h3><div class="chart-wrap"><canvas id="c_gp_trend"></canvas></div></div>
    <div class="section-label">Margin by Centre</div>
    <div class="card">
      <div class="tbl-wrap"><table><thead><tr><th>Centre</th><th>State</th><th class="num">Revenue</th><th class="num">GP</th><th class="num">GP%</th></tr></thead><tbody>
      ${centreArr.map(c => `<tr><td>${c.name}</td><td>${c.State}</td><td class="num">${fmtCr(c.rev)}</td><td class="num">${fmtCr(c.gp)}</td><td class="num"><span class="pill ${c.gpPct >= 30 ? 'good' : c.gpPct >= 20 ? 'warn' : 'bad'}">${fmtPct(c.gpPct)}</span></td></tr>`).join('')}
      </tbody></table></div>
    </div>
  `;
  mkChart('c_gp_trend', {
    type: 'bar',
    data: {
      labels: shown.map(s => monthLabel(s.Period)),
      datasets: [
        { type: 'bar', label: 'GP', data: shown.map(s => s.GP), backgroundColor: '#0ea5a0', borderRadius: 4, yAxisID: 'y' },
        { type: 'line', label: 'GP%', data: shown.map(s => s.Revenue ? (s.GP / s.Revenue * 100) : 0), borderColor: '#d97706', borderWidth: 2, pointRadius: 2, tension: .3, yAxisID: 'y1' }
      ]
    },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { position: 'top', align: 'end', labels: { boxWidth: 10, usePointStyle: true } } },
      scales: { y: { position: 'left', grid: { color: '#edf0f6' }, ticks: { callback: v => fmtL(v) } }, y1: { position: 'right', grid: { display: false }, ticks: { callback: v => v + '%' } }, x: { grid: { display: false } } } }
  });
}

function renderCSAT() {
  const pSet = new Set(filteredPeriods());
  const cSet = filteredCentreSet();
  const rows = DATA.csat_actual.filter(r => pSet.has(r.Period) && cSet.has(r.Centre));
  const byPeriod = new Map();
  for (const r of rows) { if (!byPeriod.has(r.Period)) byPeriod.set(r.Period, []); byPeriod.get(r.Period).push(r.CSAT); }
  const periods = [...byPeriod.keys()].sort();
  const trend = periods.map(p => ({ Period: p, avg: byPeriod.get(p).reduce((a, b) => a + b, 0) / byPeriod.get(p).length }));
  const byCentre = new Map();
  for (const r of rows) { if (!byCentre.has(r.Centre)) byCentre.set(r.Centre, []); byCentre.get(r.Centre).push(r.CSAT); }
  const centreAvg = [...byCentre.entries()].map(([c, v]) => ({ centre: c, avg: v.reduce((a, b) => a + b, 0) / v.length })).sort((a, b) => b.avg - a.avg);
  const overallAvg = rows.length ? rows.reduce((a, r) => a + r.CSAT, 0) / rows.length : null;
  const below85 = centreAvg.filter(c => c.avg < 85);

  document.getElementById('content').innerHTML = `
    <div class="page-title">CSAT Dashboard</div>
    <div class="page-sub">Customer satisfaction trend and centre-level scores</div>
    <div class="kpi-grid">
      ${kpiCard('Avg CSAT', fmtPct(overallAvg), csatGrowth(), trend.map(t => t.avg), '#7c3aed')}
      ${kpiCard('Centres Tracked', fmtNum(centreAvg.length), null, null)}
      ${kpiCard('Best Centre', centreAvg[0] ? `${centreAvg[0].centre} (${fmtPct(centreAvg[0].avg)})` : '—', null, null)}
      ${kpiCard('Below 85%', fmtNum(below85.length), null, null)}
    </div>
    <div class="section-label">Trend</div>
    <div class="card"><h3>CSAT Trend</h3><div class="chart-wrap"><canvas id="c_csat_trend"></canvas></div></div>
    <div class="section-label">By Centre</div>
    <div class="card">
      <div class="tbl-wrap"><table><thead><tr><th>Centre</th><th class="num">Avg CSAT</th><th>Status</th></tr></thead><tbody>
      ${centreAvg.map(c => `<tr><td>${c.centre}</td><td class="num">${fmtPct(c.avg)}</td><td><span class="pill ${c.avg >= 90 ? 'good' : c.avg >= 85 ? 'warn' : 'bad'}">${c.avg >= 90 ? 'Excellent' : c.avg >= 85 ? 'Watch' : 'Attention'}</span></td></tr>`).join('')}
      </tbody></table></div>
    </div>
  `;
  mkChart('c_csat_trend', lineConfig(trend.map(t => monthLabel(t.Period)), [{ label: 'Avg CSAT %', data: trend.map(t => t.avg), color: '#7c3aed', fill: true }], { yFmt: v => v + '%' }));
}

function scoreCentre(rev, gpPct, csat, benchRev, benchGpPct, benchCsat) {
  const revScore = benchRev ? Math.min(100, (rev / benchRev) * 60) : 0;
  const gpScore = benchGpPct ? Math.min(100, (gpPct / benchGpPct) * 100) : 0;
  const csatScore = csat != null ? csat : 80;
  return Math.round(revScore * 0.4 + gpScore * 0.35 + csatScore * 0.25);
}

function renderCentre() {
  const cRows = filteredCentreRows();
  const arr = [...cRows.entries()].map(([name, v]) => ({ name, ...v, gpPct: v.rev ? v.gp / v.rev * 100 : 0 }));
  const avgRev = arr.length ? arr.reduce((a, c) => a + c.rev, 0) / arr.length : 0;
  const avgGpPct = arr.length ? arr.reduce((a, c) => a + c.gpPct, 0) / arr.length : 0;
  const pSet = new Set(filteredPeriods());
  const csatByCentre = new Map();
  for (const r of DATA.csat_actual) { if (!pSet.has(r.Period)) continue; if (!csatByCentre.has(r.Centre)) csatByCentre.set(r.Centre, []); csatByCentre.get(r.Centre).push(r.CSAT); }
  arr.forEach(c => {
    const cs = csatByCentre.get(c.name);
    c.csat = cs ? cs.reduce((a, b) => a + b, 0) / cs.length : null;
    c.score = scoreCentre(c.rev, c.gpPct, c.csat, avgRev, avgGpPct, 85);
  });
  arr.sort((a, b) => b.score - a.score);
  const options = DATA.centres.map(c => c.Centre).sort();

  document.getElementById('content').innerHTML = `
    <div class="page-title">Centre Performance</div>
    <div class="page-sub">Weighted performance score (Revenue 40% · GP margin 35% · CSAT 25%) vs network average</div>
    <div class="explorer-picker"><select id="centreSelect"><option value="">— select a centre to explore —</option>${options.map(o => `<option value="${o}">${o}</option>`).join('')}</select></div>
    <div id="centreExplorerBody"></div>
    <div class="section-label">All Centres</div>
    <div class="card">
      <div class="tbl-wrap"><table><thead><tr><th>#</th><th>Centre</th><th>State</th><th>ARM</th><th class="num">Revenue</th><th class="num">GP%</th><th class="num">CSAT</th><th class="num">Score</th><th>Rating</th></tr></thead><tbody>
      ${arr.map((c, i) => `<tr><td>${i + 1}</td><td>${c.name}</td><td>${c.State}</td><td>${c.ARM}</td><td class="num">${fmtCr(c.rev)}</td><td class="num">${fmtPct(c.gpPct)}</td><td class="num">${c.csat != null ? fmtPct(c.csat) : '—'}</td><td class="num">${c.score}</td><td><span class="pill ${c.score >= 75 ? 'good' : c.score >= 55 ? 'warn' : 'bad'}">${c.score >= 75 ? 'Excellent' : c.score >= 55 ? 'Average' : 'Needs Attention'}</span></td></tr>`).join('')}
      </tbody></table></div>
    </div>
  `;
  document.getElementById('centreSelect').addEventListener('change', e => renderCentreExplorer(e.target.value, arr));
}

function renderCentreExplorer(name, arr) {
  const box = document.getElementById('centreExplorerBody');
  if (!name) { box.innerHTML = ''; return; }
  const c = arr.find(x => x.name === name);
  const series = ALL_PERIODS.map(p => {
    const row = DATA.by_centre.find(r => r.Period === p && r.Centre === name);
    return { Period: p, rev: row ? row.Revenue : 0, gp: row ? row.GP : 0 };
  }).slice(-18);
  box.innerHTML = `
    <div class="card" style="margin-bottom:14px;">
      <h3>${name} <span class="sub">${c.State} · ${c.ARM}</span></h3>
      <div class="kpi-grid" style="grid-template-columns:repeat(4,1fr);margin-bottom:14px;">
        ${kpiCard('Revenue (period)', fmtCr(c.rev), null, null)}
        ${kpiCard('GP%', fmtPct(c.gpPct), null, null)}
        ${kpiCard('CSAT', c.csat != null ? fmtPct(c.csat) : '—', null, null)}
        ${kpiCard('Score', c.score, null, null)}
      </div>
      <div class="chart-wrap short"><canvas id="c_centre_explorer"></canvas></div>
    </div>`;
  mkChart('c_centre_explorer', lineConfig(series.map(s => monthLabel(s.Period)), [{ label: 'Revenue', data: series.map(s => s.rev), color: '#2563eb' }, { label: 'GP', data: series.map(s => s.gp), color: '#0ea5a0' }], { yFmt: v => fmtL(v) }));
}

function makeExplorerPage(dimLabel, dimField, allValues, titlePrefix, subtitle) {
  const pSet = new Set(filteredPeriods());
  const cSet = filteredCentreSet();
  const map = aggregateBy(DATA.by_centre, dimField, pSet, cSet);
  const arr = [...map.entries()].map(([name, v]) => ({ name, ...v, gpPct: v.rev ? v.gp / v.rev * 100 : 0 })).sort((a, b) => b.rev - a.rev);

  document.getElementById('content').innerHTML = `
    <div class="page-title">${titlePrefix}</div>
    <div class="page-sub">${subtitle}</div>
    <div class="explorer-picker"><select id="dimSelect"><option value="">— select ${dimLabel.toLowerCase()} to explore —</option>${allValues.map(o => `<option value="${o}">${o}</option>`).join('')}</select></div>
    <div id="dimExplorerBody"></div>
    <div class="section-label">${dimLabel} Comparison</div>
    <div class="grid2">
      <div class="card"><h3>Revenue by ${dimLabel}</h3><div class="chart-wrap"><canvas id="c_dim_rev"></canvas></div></div>
      <div class="card"><h3>GP% by ${dimLabel}</h3><div class="chart-wrap"><canvas id="c_dim_gp"></canvas></div></div>
    </div>
    <div class="section-label">Breakdown</div>
    <div class="card">
      <div class="tbl-wrap"><table><thead><tr><th>${dimLabel}</th><th class="num">Revenue</th><th class="num">GP</th><th class="num">GP%</th></tr></thead><tbody>
      ${arr.map(r => `<tr><td>${r.name}</td><td class="num">${fmtCr(r.rev)}</td><td class="num">${fmtCr(r.gp)}</td><td class="num">${fmtPct(r.gpPct)}</td></tr>`).join('')}
      </tbody></table></div>
    </div>
  `;
  mkChart('c_dim_rev', barConfig(arr.map(a => a.name), [{ label: 'Revenue', data: arr.map(a => a.rev), color: '#2563eb' }], { horizontal: true, xFmt: v => fmtL(v) }));
  mkChart('c_dim_gp', barConfig(arr.map(a => a.name), [{ label: 'GP%', data: arr.map(a => a.gpPct.toFixed(1)), color: '#0ea5a0' }], { horizontal: true }));

  document.getElementById('dimSelect').addEventListener('change', e => {
    const val = e.target.value;
    const box = document.getElementById('dimExplorerBody');
    if (!val) { box.innerHTML = ''; return; }
    const series = ALL_PERIODS.map(p => {
      const rows = DATA.by_centre.filter(r => r.Period === p && r[dimField] === val);
      return { Period: p, rev: rows.reduce((a, r) => a + r.Revenue, 0), gp: rows.reduce((a, r) => a + r.GP, 0) };
    }).slice(-18);
    const d = arr.find(a => a.name === val);
    box.innerHTML = `<div class="card" style="margin-bottom:14px;"><h3>${val}</h3>
      <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr);margin-bottom:14px;">
        ${kpiCard('Revenue', fmtCr(d.rev), null, null)}
        ${kpiCard('GP', fmtCr(d.gp), null, null)}
        ${kpiCard('GP%', fmtPct(d.gpPct), null, null)}
      </div>
      <div class="chart-wrap short"><canvas id="c_dim_explorer"></canvas></div></div>`;
    mkChart('c_dim_explorer', lineConfig(series.map(s => monthLabel(s.Period)), [{ label: 'Revenue', data: series.map(s => s.rev), color: '#2563eb' }], { yFmt: v => fmtL(v) }));
  });
}

function renderARM() { makeExplorerPage('ARM', 'ARM', ALL_ARMS, 'ARM Dashboard', 'Area Retail Manager performance comparison and drill-through'); }
function renderState() { makeExplorerPage('State', 'State', ALL_STATES, 'State Dashboard', 'State-level revenue and margin comparison'); }

function renderBU() {
  const pSet = new Set(filteredPeriods());
  const cSet = filteredCentreSet();
  const buMap = aggregateBy(DATA.by_bu, 'Business Unit', pSet, cSet);
  const arr = [...buMap.entries()].map(([name, v]) => ({ name, ...v, gpPct: v.rev ? v.gp / v.rev * 100 : 0 })).sort((a, b) => b.rev - a.rev);
  const totalRev = arr.reduce((a, b) => a + b.rev, 0);

  document.getElementById('content').innerHTML = `
    <div class="page-title">Business Unit Dashboard</div>
    <div class="page-sub">Revenue and margin mix across service business units</div>
    <div class="grid2">
      <div class="card"><h3>Revenue Mix</h3><div class="chart-wrap"><canvas id="c_bu_mix"></canvas></div></div>
      <div class="card"><h3>GP% by Business Unit</h3><div class="chart-wrap"><canvas id="c_bu_gp"></canvas></div></div>
    </div>
    <div class="section-label">Breakdown</div>
    <div class="card">
      <div class="tbl-wrap"><table><thead><tr><th>Business Unit</th><th class="num">Revenue</th><th class="num">% of Total</th><th class="num">GP%</th></tr></thead><tbody>
      ${arr.map(r => `<tr><td>${r.name}</td><td class="num">${fmtCr(r.rev)}</td><td class="num">${fmtPct(totalRev ? r.rev / totalRev * 100 : null)}</td><td class="num">${fmtPct(r.gpPct)}</td></tr>`).join('')}
      </tbody></table></div>
    </div>
  `;
  mkChart('c_bu_mix', doughnutConfig(arr.map(a => a.name), arr.map(a => a.rev)));
  mkChart('c_bu_gp', barConfig(arr.map(a => a.name), [{ label: 'GP%', data: arr.map(a => a.gpPct.toFixed(1)), color: '#0ea5a0' }], { horizontal: true }));
}

function renderGrowth() {
  const series = monthlySeriesFiltered();
  const withGrowth = series.map((s, i) => {
    const mom = i > 0 ? pctDelta(s.Revenue, series[i - 1].Revenue) : null;
    const yoy = i >= 12 ? pctDelta(s.Revenue, series[i - 12].Revenue) : null;
    return { ...s, mom, yoy };
  });
  // quarterly
  const qMap = new Map();
  withGrowth.forEach(s => { const fq = periodInfo.get(s.Period)?.FQ; if (!fq) return; if (!qMap.has(fq)) qMap.set(fq, { rev: 0, gp: 0 }); const o = qMap.get(fq); o.rev += s.Revenue; o.gp += s.GP; });
  const qArr = [...qMap.entries()];
  const qArrGrowth = qArr.map((q, i) => ({ fq: q[0], rev: q[1].rev, qoq: i > 0 ? pctDelta(q[1].rev, qArr[i - 1][1].rev) : null }));
  const shown = withGrowth.slice(-18);

  document.getElementById('content').innerHTML = `
    <div class="page-title">Growth Dashboard</div>
    <div class="page-sub">Month-on-month, quarter-on-quarter and year-on-year growth (location filters applied)</div>
    <div class="section-label">MoM / YoY Trend</div>
    <div class="card"><h3>Revenue Growth %</h3><div class="chart-wrap"><canvas id="c_growth_moyoy"></canvas></div></div>
    <div class="section-label">Quarterly</div>
    <div class="grid2">
      <div class="card"><h3>QoQ Revenue</h3><div class="chart-wrap"><canvas id="c_growth_qoq"></canvas></div></div>
      <div class="card"><h3>Growth Table</h3><div class="tbl-wrap" style="max-height:280px;"><table><thead><tr><th>Month</th><th class="num">Revenue</th><th class="num">MoM%</th><th class="num">YoY%</th></tr></thead><tbody>
        ${shown.slice().reverse().map(s => `<tr><td>${monthLabel(s.Period)}</td><td class="num">${fmtCr(s.Revenue)}</td><td class="num">${s.mom != null ? fmtPct(s.mom) : '—'}</td><td class="num">${s.yoy != null ? fmtPct(s.yoy) : '—'}</td></tr>`).join('')}
      </tbody></table></div></div>
    </div>
  `;
  mkChart('c_growth_moyoy', lineConfig(shown.map(s => monthLabel(s.Period)), [
    { label: 'MoM %', data: shown.map(s => s.mom), color: '#2563eb' },
    { label: 'YoY %', data: shown.map(s => s.yoy), color: '#d97706' }
  ], { yFmt: v => v + '%' }));
  mkChart('c_growth_qoq', barConfig(qArrGrowth.map(q => q.fq), [{ label: 'QoQ %', data: qArrGrowth.map(q => q.qoq != null ? q.qoq.toFixed(1) : 0), color: '#0ea5a0' }], {}));
}

function renderGeo() {
  const pSet = new Set(filteredPeriods());
  const cSet = filteredCentreSet();
  const stateMap = aggregateBy(DATA.by_centre, 'State', pSet, cSet);
  const arr = [...stateMap.entries()].map(([name, v]) => ({ name, ...v, gpPct: v.rev ? v.gp / v.rev * 100 : 0 })).sort((a, b) => b.rev - a.rev);
  const total = arr.reduce((a, b) => a + b.rev, 0);
  const locTypeMap = aggregateBy(DATA.by_centre, 'LocationType', pSet, cSet);

  document.getElementById('content').innerHTML = `
    <div class="page-title">Geographic Dashboard</div>
    <div class="page-sub">Revenue distribution across states and location types</div>
    <div class="grid2">
      <div class="card"><h3>Revenue Share by State</h3><div class="chart-wrap tall"><canvas id="c_geo_state"></canvas></div></div>
      <div class="card"><h3>By Location Type</h3><div class="chart-wrap"><canvas id="c_geo_loctype"></canvas></div>
        <div class="section-label" style="margin-top:16px;">State Ranking</div>
        <div class="tbl-wrap" style="max-height:220px;"><table><thead><tr><th>State</th><th class="num">Revenue</th><th class="num">Share</th></tr></thead><tbody>
        ${arr.map(s => `<tr><td>${s.name}</td><td class="num">${fmtCr(s.rev)}</td><td class="num">${fmtPct(total ? s.rev / total * 100 : null)}</td></tr>`).join('')}
        </tbody></table></div>
      </div>
    </div>
  `;
  mkChart('c_geo_state', barConfig(arr.map(a => a.name), [{ label: 'Revenue', data: arr.map(a => a.rev), color: '#2563eb' }], { horizontal: true, xFmt: v => fmtL(v) }));
  const lt = [...locTypeMap.entries()];
  mkChart('c_geo_loctype', doughnutConfig(lt.map(l => l[0]), lt.map(l => l[1].rev)));
}

function renderRankings() {
  const cRows = filteredCentreRows();
  const arr = [...cRows.entries()].map(([name, v]) => ({ name, ...v, gpPct: v.rev ? v.gp / v.rev * 100 : 0 }));
  const byRev = [...arr].sort((a, b) => b.rev - a.rev);
  const byGp = [...arr].sort((a, b) => b.gpPct - a.gpPct);
  const bottomRev = [...arr].sort((a, b) => a.rev - b.rev).slice(0, 10);

  document.getElementById('content').innerHTML = `
    <div class="page-title">Rankings Dashboard</div>
    <div class="page-sub">Top and bottom performing centres for the selected filters</div>
    <div class="grid2">
      <div class="card"><h3>Top 10 by Revenue</h3><div class="chart-wrap"><canvas id="c_rank_rev"></canvas></div></div>
      <div class="card"><h3>Top 10 by GP%</h3><div class="chart-wrap"><canvas id="c_rank_gp"></canvas></div></div>
    </div>
    <div class="section-label">Bottom 10 by Revenue</div>
    <div class="card">
      <div class="tbl-wrap"><table><thead><tr><th>Centre</th><th>State</th><th class="num">Revenue</th><th class="num">GP%</th></tr></thead><tbody>
      ${bottomRev.map(c => `<tr><td>${c.name}</td><td>${c.State}</td><td class="num">${fmtCr(c.rev)}</td><td class="num">${fmtPct(c.gpPct)}</td></tr>`).join('')}
      </tbody></table></div>
    </div>
  `;
  const top10rev = byRev.slice(0, 10);
  mkChart('c_rank_rev', barConfig(top10rev.map(c => c.name), [{ label: 'Revenue', data: top10rev.map(c => c.rev), color: '#2563eb' }], { horizontal: true, xFmt: v => fmtL(v) }));
  const top10gp = byGp.slice(0, 10);
  mkChart('c_rank_gp', barConfig(top10gp.map(c => c.name), [{ label: 'GP%', data: top10gp.map(c => c.gpPct.toFixed(1)), color: '#0ea5a0' }], { horizontal: true }));
}

function renderExceptions() {
  const cRows = filteredCentreRows();
  const arr = [...cRows.entries()].map(([name, v]) => ({ name, ...v, gpPct: v.rev ? v.gp / v.rev * 100 : 0 }));
  const avgRev = arr.length ? arr.reduce((a, c) => a + c.rev, 0) / arr.length : 0;
  const flags = arr.map(c => {
    const issues = [];
    if (c.gpPct < 20 && c.rev > 0) issues.push({ sev: 'bad', txt: `GP margin ${fmtPct(c.gpPct)} — below 20% floor` });
    else if (c.gpPct < 28 && c.rev > 0) issues.push({ sev: 'warn', txt: `GP margin ${fmtPct(c.gpPct)} — below 28% target` });
    if (avgRev && c.rev < avgRev * 0.4) issues.push({ sev: 'warn', txt: `Revenue ${fmtCr(c.rev)} — well below network average ${fmtCr(avgRev)}` });
    if (!issues.length) issues.push({ sev: 'good', txt: 'No exceptions flagged' });
    return { ...c, issues };
  }).sort((a, b) => (a.issues[0].sev === 'bad' ? 0 : a.issues[0].sev === 'warn' ? 1 : 2) - (b.issues[0].sev === 'bad' ? 0 : b.issues[0].sev === 'warn' ? 1 : 2));
  const critCount = flags.filter(f => f.issues.some(i => i.sev === 'bad')).length;
  const warnCount = flags.filter(f => f.issues.some(i => i.sev === 'warn') && !f.issues.some(i => i.sev === 'bad')).length;

  document.getElementById('content').innerHTML = `
    <div class="page-title">Exception Dashboard</div>
    <div class="page-sub">Rule-based red/amber/green flags per centre for the selected filters</div>
    <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr);">
      ${kpiCard('Critical', fmtNum(critCount), null, null)}
      ${kpiCard('Warning', fmtNum(warnCount), null, null)}
      ${kpiCard('Healthy', fmtNum(flags.length - critCount - warnCount), null, null)}
    </div>
    <div class="section-label">Flagged Centres</div>
    <div class="card">
      <div class="tbl-wrap"><table><thead><tr><th>Centre</th><th class="num">Revenue</th><th class="num">GP%</th><th>Issues</th></tr></thead><tbody>
      ${flags.map(f => `<tr><td>${f.name}</td><td class="num">${fmtCr(f.rev)}</td><td class="num">${fmtPct(f.gpPct)}</td><td>${f.issues.map(i => `<span class="pill ${i.sev}">${i.txt}</span>`).join(' ')}</td></tr>`).join('')}
      </tbody></table></div>
    </div>
  `;
}

function renderForecast() {
  const series = monthlySeriesFiltered().slice(-12);
  const fc = linregForecast(series.map(s => s.Revenue), 3);
  const nextPeriods = ['+1 mo', '+2 mo', '+3 mo'];
  const labels = [...series.map(s => monthLabel(s.Period)), ...nextPeriods];
  const histData = [...series.map(s => s.Revenue), ...Array(3).fill(null)];
  const fcData = [...Array(series.length - 1).fill(null), series[series.length - 1].Revenue, ...fc.values];
  const lowerData = [...Array(series.length).fill(null), ...fc.lower];
  const upperData = [...Array(series.length).fill(null), ...fc.upper];

  document.getElementById('content').innerHTML = `
    <div class="page-title">Forecast Dashboard</div>
    <div class="page-sub">Simple linear-trend revenue forecast (next 3 months, ~80% band) based on last 12 months, location filters applied</div>
    <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr);">
      ${kpiCard('Next Month (proj.)', fmtCr(fc.values[0]), null, null)}
      ${kpiCard('Month +2 (proj.)', fmtCr(fc.values[1]), null, null)}
      ${kpiCard('Month +3 (proj.)', fmtCr(fc.values[2]), null, null)}
    </div>
    <div class="section-label">Trend + Projection</div>
    <div class="card"><div class="chart-wrap tall"><canvas id="c_forecast"></canvas></div></div>
    <div class="footer-note">Linear regression on the trailing 12 months — a simple trend line, not a seasonal or ML model. Treat as directional only.</div>
  `;
  mkChart('c_forecast', {
    type: 'line',
    data: { labels, datasets: [
      { label: 'Actual', data: histData, borderColor: '#2563eb', backgroundColor: '#2563eb1a', tension: .3, pointRadius: 2, borderWidth: 2 },
      { label: 'Forecast', data: fcData, borderColor: '#d97706', borderDash: [5, 4], tension: .3, pointRadius: 2, borderWidth: 2 },
      { label: 'Upper band', data: upperData, borderColor: 'transparent', backgroundColor: 'rgba(217,119,6,.08)', fill: '+1', pointRadius: 0 },
      { label: 'Lower band', data: lowerData, borderColor: 'transparent', pointRadius: 0 }
    ] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'top', align: 'end', labels: { boxWidth: 10, usePointStyle: true } } },
      scales: { x: { grid: { display: false } }, y: { grid: { color: '#edf0f6' }, ticks: { callback: v => fmtL(v) } } } }
  });
}

function renderAI() {
  const { periods, cur, prev, revDelta, gpDelta } = currentKPIs();
  const cRows = filteredCentreRows();
  const arr = [...cRows.entries()].map(([name, v]) => ({ name, ...v, gpPct: v.rev ? v.gp / v.rev * 100 : 0 }));
  const sorted = [...arr].sort((a, b) => b.rev - a.rev);
  const worstGp = [...arr].sort((a, b) => a.gpPct - b.gpPct).slice(0, 3);
  const bullets = [];
  bullets.push(revDelta != null ? `Revenue is ${revDelta >= 0 ? 'up' : 'down'} ${Math.abs(revDelta).toFixed(1)}% vs the prior comparable window (${fmtCr(cur.rev)} vs ${fmtCr(prev.rev)}).` : `Revenue for the selected period is ${fmtCr(cur.rev)}.`);
  bullets.push(gpDelta != null ? `GP is ${gpDelta >= 0 ? 'up' : 'down'} ${Math.abs(gpDelta).toFixed(1)}% vs the prior window, landing at ${fmtPct(cur.rev ? cur.gp / cur.rev * 100 : null)} margin.` : `Overall GP margin is ${fmtPct(cur.rev ? cur.gp / cur.rev * 100 : null)}.`);
  if (sorted.length) bullets.push(`${sorted[0].name} is the top contributor at ${fmtCr(sorted[0].rev)}, ${sorted.length > 1 ? `followed by ${sorted[1].name} at ${fmtCr(sorted[1].rev)}.` : '.'}`);
  if (worstGp.length) bullets.push(`Lowest-margin centres to review: ${worstGp.map(c => `${c.name} (${fmtPct(c.gpPct)})`).join(', ')}.`);
  bullets.push(`${arr.length} centre(s) are contributing under the current filters.`);

  document.getElementById('content').innerHTML = `
    <div class="page-title">AI Insights</div>
    <div class="page-sub">Offline, rule-based narrative generated from the current filter selection</div>
    <div class="hero"><h3>Narrative Summary</h3><p>${bullets.join(' ')}</p></div>
    <div class="section-label">Key Observations</div>
    <div class="card">${bullets.map(b => `<div class="alert-item good"><div class="dot"></div><div class="txt">${b}</div></div>`).join('')}</div>
    <div class="footer-note">This is a deterministic, rule-based summary (no live LLM call) — consistent every time for the same filters.</div>
  `;
}

function renderTargets() {
  const pSet = new Set(filteredPeriods());
  const cSet = filteredCentreSet();
  const revRows = DATA.revenue_target_achievement.filter(r => pSet.has(r.Period) && cSet.has(r.Centre));
  const csatRows = DATA.csat_target_achievement.filter(r => pSet.has(r.Period) && cSet.has(r.Centre));

  const revByCentre = new Map();
  for (const r of revRows) { if (!revByCentre.has(r.Centre)) revByCentre.set(r.Centre, { target: 0, actual: 0 }); const o = revByCentre.get(r.Centre); o.target += r.Target || 0; o.actual += r.Revenue || 0; }
  const revArr = [...revByCentre.entries()].map(([name, v]) => ({ name, ...v, ach: v.target ? v.actual / v.target * 100 : null })).sort((a, b) => (b.ach ?? -1) - (a.ach ?? -1));

  const csatByCentre = new Map();
  for (const r of csatRows) { if (!csatByCentre.has(r.Centre)) csatByCentre.set(r.Centre, { target: [], actual: [] }); const o = csatByCentre.get(r.Centre); if (r.Target != null) o.target.push(r.Target); if (r.CSAT != null) o.actual.push(r.CSAT); }
  const csatArr = [...csatByCentre.entries()].map(([name, v]) => {
    const t = v.target.length ? v.target.reduce((a, b) => a + b, 0) / v.target.length : null;
    const a = v.actual.length ? v.actual.reduce((a, b) => a + b, 0) / v.actual.length : null;
    return { name, target: t, actual: a, ach: (t && a != null) ? a / t * 100 : null };
  }).sort((a, b) => (b.ach ?? -1) - (a.ach ?? -1));

  const revTotalTarget = revArr.reduce((a, r) => a + r.target, 0);
  const revTotalActual = revArr.reduce((a, r) => a + r.actual, 0);
  const revOverallAch = revTotalTarget ? revTotalActual / revTotalTarget * 100 : null;
  const csatValid = csatArr.filter(c => c.ach != null);
  const csatOverallAch = csatValid.length ? csatValid.reduce((a, c) => a + c.ach, 0) / csatValid.length : null;

  document.getElementById('content').innerHTML = `
    <div class="page-title">Target vs Achievement</div>
    <div class="page-sub">Revenue (centre-wise) and CSAT targets vs actuals. License targets are not yet available — skipped for this version.</div>
    <div class="kpi-grid" style="grid-template-columns:repeat(4,1fr);">
      ${kpiCard('Revenue Target', fmtCr(revTotalTarget), null, null)}
      ${kpiCard('Revenue Actual', fmtCr(revTotalActual), null, null)}
      ${kpiCard('Revenue Achievement', fmtPct(revOverallAch), null, null)}
      ${kpiCard('CSAT Achievement (avg)', fmtPct(csatOverallAch), null, null)}
    </div>
    <div class="section-label">Revenue — Target vs Achievement by Centre</div>
    <div class="card">
      ${revArr.length ? `
      <div class="chart-wrap" style="margin-bottom:16px;"><canvas id="c_target_rev"></canvas></div>
      <div class="tbl-wrap"><table><thead><tr><th>Centre</th><th class="num">Target</th><th class="num">Actual</th><th class="num">Achievement</th></tr></thead><tbody>
      ${revArr.map(r => `<tr><td>${r.name}</td><td class="num">${fmtCr(r.target)}</td><td class="num">${fmtCr(r.actual)}</td><td class="num"><span class="pill ${r.ach == null ? 'neutral' : r.ach >= 100 ? 'good' : r.ach >= 80 ? 'warn' : 'bad'}">${r.ach != null ? fmtPct(r.ach, 0) : 'no target'}</span></td></tr>`).join('')}
      </tbody></table></div>` : `<div class="empty-state">No Revenue Target data for the selected filters.</div>`}
    </div>
    <div class="section-label">CSAT — Target vs Achievement by Centre</div>
    <div class="card">
      ${csatArr.length ? `
      <div class="tbl-wrap"><table><thead><tr><th>Centre</th><th class="num">Target</th><th class="num">Actual</th><th class="num">Achievement</th></tr></thead><tbody>
      ${csatArr.map(r => `<tr><td>${r.name}</td><td class="num">${r.target != null ? fmtPct(r.target) : '—'}</td><td class="num">${r.actual != null ? fmtPct(r.actual) : '—'}</td><td class="num"><span class="pill ${r.ach == null ? 'neutral' : r.ach >= 100 ? 'good' : r.ach >= 90 ? 'warn' : 'bad'}">${r.ach != null ? fmtPct(r.ach, 0) : 'no target'}</span></td></tr>`).join('')}
      </tbody></table></div>` : `<div class="empty-state">No CSAT Target data for the selected filters.</div>`}
    </div>
    <div class="footer-note">License sales targets skipped for this version (no target sheet supplied yet) — add a License Target sheet to the master file to enable it.</div>
  `;
  if (revArr.length) {
    const top = revArr.slice(0, 15);
    mkChart('c_target_rev', barConfig(top.map(r => r.name), [{ label: 'Target', data: top.map(r => r.target), color: '#94a3b8' }, { label: 'Actual', data: top.map(r => r.actual), color: '#2563eb' }], { horizontal: true, xFmt: v => fmtL(v) }));
  }
}

// ============================================================
// NAV, FILTERS, INIT
// ============================================================

const PAGES = [
  { id: 'exec', label: 'Executive Overview', ic: '◆', fn: renderExec },
  { id: 'revenue', label: 'Revenue Analytics', ic: '₹', fn: renderRevenue },
  { id: 'gp', label: 'GP Analytics', ic: '％', fn: renderGP },
  { id: 'csat', label: 'CSAT Dashboard', ic: '☺', fn: renderCSAT },
  { id: 'centre', label: 'Centre Performance', ic: '⌂', fn: renderCentre },
  { id: 'arm', label: 'ARM Dashboard', ic: '◈', fn: renderARM },
  { id: 'state', label: 'State Dashboard', ic: '⬢', fn: renderState },
  { id: 'bu', label: 'Business Unit', ic: '▦', fn: renderBU },
  { id: 'growth', label: 'Growth Dashboard', ic: '↗', fn: renderGrowth },
  { id: 'geo', label: 'Geographic', ic: '⊙', fn: renderGeo },
  { id: 'rankings', label: 'Rankings', ic: '☰', fn: renderRankings },
  { id: 'exceptions', label: 'Exceptions', ic: '⚑', fn: renderExceptions },
  { id: 'forecast', label: 'Forecast', ic: '⤳', fn: renderForecast },
  { id: 'ai', label: 'AI Insights', ic: '✦', fn: renderAI },
  { id: 'targets', label: 'Target vs Achievement', ic: '⊕', fn: renderTargets },
];

let activePage = 'exec';

function buildNav() {
  const nav = document.getElementById('nav');
  nav.innerHTML = PAGES.map(p => `<div class="nav-item${p.id === activePage ? ' active' : ''}" data-page="${p.id}"><span class="ic">${p.ic}</span>${p.label}</div>`).join('');
  nav.querySelectorAll('.nav-item').forEach(el => el.addEventListener('click', () => {
    activePage = el.dataset.page;
    buildNav();
    renderActive();
    window.scrollTo(0, 0);
  }));
}

function renderActive() {
  const page = PAGES.find(p => p.id === activePage);
  document.getElementById('activeFilterPill').textContent = fmtActivePill();
  page.fn();
}

function populateFilters() {
  const fy = document.getElementById('f_fy');
  fy.innerHTML = `<option value="all">All</option>` + ALL_FYS.map(f => `<option value="${f}">${f}</option>`).join('');
  const q = document.getElementById('f_q');
  q.innerHTML = `<option value="all">All</option>` + [1, 2, 3, 4].map(n => `<option value="${n}">Q${n}</option>`).join('');
  const month = document.getElementById('f_month');
  month.innerHTML = `<option value="all">All</option>` + ALL_PERIODS.slice().reverse().map(p => `<option value="${p}">${monthLabel(p)}</option>`).join('');
  const loctype = document.getElementById('f_loctype');
  loctype.innerHTML = `<option value="all">All</option>` + ALL_LOCTYPES.map(l => `<option value="${l}">${l}</option>`).join('');
  const st = document.getElementById('f_state');
  st.innerHTML = `<option value="all">All</option>` + ALL_STATES.map(s => `<option value="${s}">${s}</option>`).join('');
  const arm = document.getElementById('f_arm');
  arm.innerHTML = `<option value="all">All</option>` + ALL_ARMS.map(a => `<option value="${a}">${a}</option>`).join('');
  document.getElementById('latestPeriod').textContent = monthLabel(ALL_PERIODS[ALL_PERIODS.length - 1]);
}

function wireFilters() {
  document.getElementById('f_fy').addEventListener('change', e => { state.fy = e.target.value; renderActive(); });
  document.getElementById('f_q').addEventListener('change', e => { state.q = e.target.value; renderActive(); });
  document.getElementById('f_month').addEventListener('change', e => { state.month = e.target.value; renderActive(); });
  document.getElementById('f_from').addEventListener('change', e => { state.from = e.target.value; renderActive(); });
  document.getElementById('f_to').addEventListener('change', e => { state.to = e.target.value; renderActive(); });
  document.getElementById('f_loctype').addEventListener('change', e => { state.loctype = e.target.value; renderActive(); });
  document.getElementById('f_state').addEventListener('change', e => { state.st = e.target.value; renderActive(); });
  document.getElementById('f_arm').addEventListener('change', e => { state.arm = e.target.value; renderActive(); });
  document.getElementById('resetBtn').addEventListener('click', () => {
    state.fy = 'all'; state.q = 'all'; state.month = 'all'; state.from = ''; state.to = '';
    state.loctype = 'all'; state.st = 'all'; state.arm = 'all';
    document.getElementById('f_fy').value = 'all';
    document.getElementById('f_q').value = 'all';
    document.getElementById('f_month').value = 'all';
    document.getElementById('f_from').value = '';
    document.getElementById('f_to').value = '';
    document.getElementById('f_loctype').value = 'all';
    document.getElementById('f_state').value = 'all';
    document.getElementById('f_arm').value = 'all';
    renderActive();
  });
}

function init() {
  populateFilters();
  wireFilters();
  buildNav();
  renderActive();
  document.getElementById('loading-overlay').style.display = 'none';
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
