// Small dependency-free charts (inline SVG / HTML) that follow the theme through CSS variables.
import { esc, fmtNum, fmtDate } from './utils.js';

export const compact = (n) => {
  const a = Math.abs(n);
  if (a >= 1e7) return (n / 1e7).toFixed(a >= 1e8 ? 0 : 1).replace(/\.0$/, '') + ' Cr';
  if (a >= 1e5) return (n / 1e5).toFixed(a >= 1e6 ? 0 : 1).replace(/\.0$/, '') + ' Lac';
  if (a >= 1e3) return (n / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return String(Math.round(n));
};
const niceMax = (v) => {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= v) || 10 * p;
};

// Grouped daily bars. series: [{key, label, color}]; data: [{date, <key>: number}]
export function barChart(data, series, { height = 190, width = 720 } = {}) {
  const pad = { l: 44, r: 6, t: 8, b: 20 };
  const W = width - pad.l - pad.r; const H = height - pad.t - pad.b;
  const max = niceMax(Math.max(0, ...data.flatMap((d) => series.map((s) => d[s.key]))));
  const y = (v) => pad.t + H - (Math.max(0, v) / max) * H;
  const step = W / Math.max(1, data.length);
  const bw = Math.max(2, Math.min(14, (step * 0.72) / series.length));
  let svg = '';
  for (let i = 0; i <= 4; i++) { const v = (max / 4) * i; svg += `<line class="grid" x1="${pad.l}" x2="${width - pad.r}" y1="${y(v)}" y2="${y(v)}"/><text x="${pad.l - 6}" y="${y(v) + 3}" text-anchor="end">${compact(v)}</text>`; }
  const every = Math.ceil(data.length / 8);
  data.forEach((d, i) => {
    const x0 = pad.l + i * step + (step - bw * series.length) / 2;
    series.forEach((s, j) => { const top = y(d[s.key]); svg += `<rect x="${x0 + j * bw}" y="${top}" width="${bw - 1}" height="${Math.max(0, pad.t + H - top)}" rx="2" style="fill:${s.color}"/>`; });
    if (i % every === 0) svg += `<text x="${pad.l + i * step + step / 2}" y="${height - 5}" text-anchor="middle">${esc(d.date.slice(8) + '/' + d.date.slice(5, 7))}</text>`;
    svg += `<rect class="hit" x="${pad.l + i * step}" y="${pad.t}" width="${step}" height="${H}"><title>${esc(fmtDate(d.date))}\n${series.map((s) => `${esc(s.label)}: ${fmtNum(d[s.key])}`).join('\n')}</title></rect>`;
  });
  return `<div class="legend mb-2">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}</div>
    <svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(series.map((s) => s.label).join(' and '))} by day">${svg}</svg>`;
}

const PALETTE = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)'];

// parts: [{label, value, color?}]
export function donut(parts, { center = '', size = 150 } = {}) {
  const total = parts.reduce((s, p) => s + Math.max(0, p.value), 0);
  const r = 56; const C = 2 * Math.PI * r;
  let off = 0;
  const arcs = total > 0 ? parts.map((p, i) => {
    const len = (Math.max(0, p.value) / total) * C;
    const a = `<circle r="${r}" cx="70" cy="70" fill="none" stroke-width="18" style="stroke:${p.color || PALETTE[i % PALETTE.length]}" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"><title>${esc(p.label)}: ${fmtNum(p.value)}</title></circle>`;
    off += len; return a;
  }).join('') : `<circle r="${r}" cx="70" cy="70" fill="none" stroke-width="18" style="stroke:var(--bs-secondary-bg)"/>`;
  return `<div class="donut-wrap"><svg viewBox="0 0 140 140" width="${size}" height="${size}" role="img" aria-label="Breakdown">${arcs}
      <text x="70" y="68" text-anchor="middle" style="font-size:19px;font-weight:800;fill:var(--bs-body-color)">${esc(compact(total))}</text>
      <text x="70" y="84" text-anchor="middle" style="font-size:10px;fill:var(--bs-secondary-color)">${esc(center)}</text></svg>
    <div class="donut-key">${parts.map((p, i) => `<div><i style="background:${p.color || PALETTE[i % PALETTE.length]}"></i><span>${esc(p.label)}</span><b>${compact(p.value)}</b></div>`).join('')}</div></div>`;
}

// Horizontal ranking bars. rows: [{label, value, href?}]
export function rankBars(rows) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return rows.map((r) => `<div class="bar-row">${r.href ? `<a class="name text-decoration-none" href="${esc(r.href)}">${esc(r.label)}</a>` : `<span class="name">${esc(r.label)}</span>`}
    <div class="track"><span style="width:${Math.max(0, (r.value / max) * 100)}%"></span></div><span class="val">${compact(r.value)}</span></div>`).join('');
}

// Achievement meter: red below 60 %, amber below 90 %, green above.
export function meter(pct) {
  if (pct === null || pct === undefined) return '';
  const color = pct >= 90 ? 'var(--bs-success)' : pct >= 60 ? 'var(--bs-warning)' : 'var(--bs-danger)';
  return `<div class="meter" title="${Math.round(pct)}% of target"><span style="width:${Math.max(0, Math.min(100, pct))}%;background:${color}"></span></div>`;
}
