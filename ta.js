// 기술적 분석 차트 (외부 라이브러리 없음)
// 자동 추세 채널 · 상승/하락 추세선과 돌파일 · 저항/지지대 · 이동평균 · RSI와 다이버전스 · 일목 구름 · 매물대 · 주봉/월봉 · 한 줄 요약
// 사용: TA.mount(element, {code, name, currency, bars:[[날짜,시,고,저,종,거래량], ...]})
(function () {
  'use strict';

  // ================================================================ 계산
  const toBars = (raw) => raw.filter((r) => r && r[4] != null && r[2] != null && r[3] != null)
    .map((r) => ({ t: r[0], o: +(r[1] ?? r[4]), h: +r[2], l: +r[3], c: +r[4], v: +(r[5] || 0) }));

  function aggregate(bars, tf) {
    if (tf === 'D') return bars;
    const key = (t) => {
      if (tf === 'M') return t.slice(0, 7);
      const d = new Date(t + 'T00:00:00Z'); const wd = (d.getUTCDay() + 6) % 7; // 월요일 시작
      return new Date(d.getTime() - wd * 86400000).toISOString().slice(0, 10);
    };
    const out = [];
    for (const b of bars) {
      const k = key(b.t), last = out.at(-1);
      if (last && last.k === k) { last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c; last.v += b.v; last.t = b.t; }
      else out.push({ k, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
    }
    return out;
  }
  function sma(a, n) { const o = new Array(a.length).fill(null); let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) o[i] = s / n; } return o; }
  function rsi(c, n = 14) {
    const o = new Array(c.length).fill(null); if (c.length <= n) return o;
    let g = 0, l = 0;
    for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
    g /= n; l /= n; o[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    for (let i = n + 1; i < c.length; i++) { const d = c[i] - c[i - 1]; g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
    return o;
  }
  function atr(b, n = 14) { let s = 0, k = 0; for (let i = Math.max(1, b.length - n); i < b.length; i++) { s += Math.max(b[i].h - b[i].l, Math.abs(b[i].h - b[i - 1].c), Math.abs(b[i].l - b[i - 1].c)); k++; } return k ? s / k : 0; }
  // 스윙 고점/저점: 좌우 k개 봉보다 높거나(낮거나) 같은 지점
  function swings(b, k) {
    const hi = [], lo = [];
    for (let i = k; i < b.length - k; i++) {
      let H = true, L = true;
      for (let j = i - k; j <= i + k; j++) { if (j === i) continue; if (b[j].h > b[i].h) H = false; if (b[j].l < b[i].l) L = false; }
      if (H && (!hi.length || i - hi.at(-1) > k)) hi.push(i);
      if (L && (!lo.length || i - lo.at(-1) > k)) lo.push(i);
    }
    return { hi, lo };
  }
  function linreg(xs, ys) {
    const n = xs.length; let sx = 0, sy = 0, sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; sxy += xs[i] * ys[i]; sxx += xs[i] * xs[i]; syy += ys[i] * ys[i]; }
    const b = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1), a = (sy - b * sx) / n;
    const r = (n * sxy - sx * sy) / Math.sqrt(Math.max(1e-12, (n * sxx - sx * sx) * (n * syy - sy * sy)));
    return { a, b, r2: r * r };
  }
  // 회귀 추세 채널: 종가 회귀선에 고가·저가 최대 이탈만큼 평행선
  function channel(b, i0, label) {
    const i1 = b.length - 1; if (i1 - i0 < 15) return null;
    const xs = [], ys = []; for (let i = i0; i <= i1; i++) { xs.push(i); ys.push(b[i].c); }
    const { a, b: s, r2 } = linreg(xs, ys);
    let up = -Infinity, dn = Infinity;
    for (let i = i0; i <= i1; i++) { const m = a + s * i; up = Math.max(up, b[i].h - m); dn = Math.min(dn, b[i].l - m); }
    const mid = a + s * i1, chg = (s * (i1 - i0)) / ((a + s * i0) || 1);
    const kind = chg > 0.06 ? '상승' : chg < -0.06 ? '하락' : '횡보';
    const lower = mid + dn, upper = mid + up, c = b[i1].c;
    return { i0, i1, a, s, up, dn, r2, kind, label, upper, lower, toLower: (lower / c - 1) * 100, toUpper: (upper / c - 1) * 100, pos: (c - lower) / ((upper - lower) || 1) };
  }
  // 추세선: 최근 스윙 저점(상승선)·고점(하락선) 두 개를 잇고, 그 사이 종가가 선을 깨지 않은 조합
  function trendLines(b, sw, from) {
    const n = b.length, c = b.at(-1).c;
    const valid = (i, j, val, dir) => {
      const sl = (val(j) - val(i)) / (j - i);
      for (let k = i + 1; k < j; k++) { const y = val(i) + sl * (k - i); if (dir > 0 ? b[k].c < y * 0.995 : b[k].c > y * 1.005) return null; }
      return sl;
    };
    let up = null, down = null;
    const lows = sw.lo.filter((i) => i >= from), highs = sw.hi.filter((i) => i >= from);
    for (let jj = lows.length - 1; jj >= 1 && !up; jj--) for (let ii = jj - 1; ii >= 0; ii--) {
      const i = lows[ii], j = lows[jj]; if (b[i].l >= b[j].l || j - i < 5) continue;
      const sl = valid(i, j, (k) => b[k].l, 1); if (sl == null) continue;
      up = { i, j, p0: b[i].l, sl }; break;
    }
    for (let jj = highs.length - 1; jj >= 1 && !down; jj--) for (let ii = jj - 1; ii >= 0; ii--) {
      const i = highs[ii], j = highs[jj]; if (b[i].h <= b[j].h || j - i < 5) continue;
      const sl = valid(i, j, (k) => b[k].h, -1); if (sl == null) continue;
      down = { i, j, p0: b[i].h, sl }; break;
    }
    const at = (L, k) => L.p0 + L.sl * (k - L.i);
    for (const L of [up, down]) {
      if (!L) continue;
      L.now = at(L, n - 1); L.dist = (L.now / c - 1) * 100;
      const isUp = L === up; L.cross = null;
      for (let k = L.j + 1; k < n; k++) { const y = at(L, k); if (isUp ? b[k].c < y : b[k].c > y) { L.cross = k; break; } }
    }
    return { up, down, at };
  }
  // 저항·지지대: 스윙 고저점이 몰린 가격대 (3번 이상)
  function zones(b, sw, from) {
    const c = b.at(-1).c, tol = Math.max(c * 0.012, atr(b) * 0.6);
    const pts = [...sw.hi.filter((i) => i >= from).map((i) => ({ i, p: b[i].h })), ...sw.lo.filter((i) => i >= from).map((i) => ({ i, p: b[i].l }))].sort((x, y) => x.p - y.p);
    const groups = [];
    for (const q of pts) { const g = groups.at(-1); if (g && q.p - g.pts[0].p <= tol * 2) g.pts.push(q); else groups.push({ pts: [q] }); }
    const out = [];
    for (const g of groups) {
      if (g.pts.length < 3) continue;
      const ps = g.pts.map((x) => x.p), lo = Math.min(...ps), hi = Math.max(...ps), mid = (lo + hi) / 2, last = Math.max(...g.pts.map((x) => x.i));
      const z = { lo: Math.min(lo, mid - tol * 0.4), hi: Math.max(hi, mid + tol * 0.4), n: g.pts.length, last };
      if (c > z.hi) {
        // 위에서 돌파했는지: 최근 40봉 안에 이 대역 아래에서 위로 올라온 날
        let br = null; for (let k = Math.max(1, b.length - 40); k < b.length; k++) if (b[k - 1].c <= z.hi && b[k].c > z.hi) br = k;
        if (br != null) { const held = b.slice(br + 1).some((x) => x.l <= z.hi); z.role = '저항'; z.note = held ? '돌파 후 지지 확인' : '돌파, 지지 확인 전'; z.br = br; }
        else { z.role = '지지'; }
      } else if (c < z.lo) z.role = '저항';
      else z.role = '현재 가격대';
      out.push(z);
    }
    return out.sort((x, y) => Math.abs((x.lo + x.hi) / 2 - c) - Math.abs((y.lo + y.hi) / 2 - c)).slice(0, 5);
  }
  function ichimoku(b) {
    const n = b.length, hh = (i, p) => { let m = -Infinity; for (let k = Math.max(0, i - p + 1); k <= i; k++) m = Math.max(m, b[k].h); return m; };
    const ll = (i, p) => { let m = Infinity; for (let k = Math.max(0, i - p + 1); k <= i; k++) m = Math.min(m, b[k].l); return m; };
    const A = new Array(n + 26).fill(null), B = new Array(n + 26).fill(null);
    for (let i = 0; i < n; i++) {
      if (i >= 25) A[i + 26] = ((hh(i, 9) + ll(i, 9)) / 2 + (hh(i, 26) + ll(i, 26)) / 2) / 2;
      if (i >= 51) B[i + 26] = (hh(i, 52) + ll(i, 52)) / 2;
    }
    return { A, B };
  }
  function volumeProfile(b, i0, bins = 36) {
    let lo = Infinity, hi = -Infinity; for (let i = i0; i < b.length; i++) { lo = Math.min(lo, b[i].l); hi = Math.max(hi, b[i].h); }
    const step = (hi - lo) / bins || 1, vol = new Array(bins).fill(0);
    for (let i = i0; i < b.length; i++) {
      const a = Math.max(0, Math.floor((b[i].l - lo) / step)), z = Math.min(bins - 1, Math.floor((b[i].h - lo) / step));
      for (let k = a; k <= z; k++) vol[k] += b[i].v / (z - a + 1);
    }
    let poc = 0; vol.forEach((v, k) => { if (v > vol[poc]) poc = k; });
    return { lo, step, vol, poc, pocPrice: lo + step * (poc + 0.5) };
  }
  function divergences(b, r, sw, from) {
    const out = [];
    const pair = (arr, bull) => {
      const xs = arr.filter((i) => i >= from && r[i] != null);
      for (let k = 1; k < xs.length; k++) {
        const i = xs[k - 1], j = xs[k]; if (j - i < 5 || j - i > 80) continue;
        if (bull && b[j].l < b[i].l && r[j] > r[i] + 2) out.push({ i, j, bull: true });
        if (!bull && b[j].h > b[i].h && r[j] < r[i] - 2) out.push({ i, j, bull: false });
      }
    };
    pair(sw.lo, true); pair(sw.hi, false);
    return out.slice(-6);
  }

  // 한 화면에 필요한 계산 묶음
  const RANGE_BARS = { D: { '3M': 63, '6M': 126, '1Y': 250, '2Y': 500, '5Y': 1250 }, W: { '6M': 26, '1Y': 52, '2Y': 104, '5Y': 260 }, M: { '2Y': 24, '5Y': 60 } };
  // st.view: 화면에 보이는 봉 개수, st.offset: 오른쪽(최근)에서 숨긴 봉 개수 → 끌어서 과거로 이동
  // 선·구간은 '화면 오른쪽 끝 날짜까지의 자료'로 다시 계산해서, 과거로 가면 그때 기준의 채널·추세선이 보여요
  function analyze(daily, st) {
    const full = aggregate(daily, st.tf);
    st.offset = Math.max(0, Math.min(st.offset || 0, full.length - 30));
    const b = full.slice(0, full.length - st.offset), n = b.length;
    const view = Math.max(20, Math.min(n, st.view || RANGE_BARS[st.tf][st.range] || n)), from = n - view;
    const k = st.tf === 'D' ? 5 : st.tf === 'W' ? 3 : 2;
    const closes = b.map((x) => x.c), sw = swings(b, k);
    const ma = {}; for (const p of [5, 10, 20, 50, 100, 150, 200]) ma[p] = sma(closes, p);
    const R = rsi(closes);
    // 채널: 자동이면 3·6·12개월 중 회귀가 가장 잘 맞는 것
    const per = st.tf === 'D' ? { '3개월': 63, '6개월': 126, '1년': 250 } : st.tf === 'W' ? { '3개월': 13, '6개월': 26, '1년': 52 } : { '6개월': 6, '1년': 12, '2년': 24 };
    let ch = null;
    if (st.lines === 'auto') { for (const [lab, len] of Object.entries(per)) { const c = n - len >= 0 ? channel(b, n - len, lab) : null; if (c && (!ch || c.r2 > ch.r2)) ch = c; } if (ch) ch.auto = true; }
    else if (st.lines === 'channel') { const len = per[st.chLen] || Object.values(per)[1]; ch = channel(b, Math.max(0, n - len), st.chLen); }
    const tl = trendLines(b, sw, Math.max(0, n - Math.min(view, st.tf === 'D' ? 160 : 60)));
    const zs = zones(b, sw, from);
    const ich = ichimoku(b), vp = volumeProfile(b, from), dv = divergences(b, R, sw, from);
    return { b, n, from, sw, ma, R, ch, tl, zs, ich, vp, dv, total: full.length };
  }

  // 한 줄 요약 (일봉 기준 + 주봉 추세선)
  function summarize(daily) {
    const b = daily, c = b.at(-1).c, sw = swings(b, 5);
    let ch = null; for (const [lab, len] of [['3개월', 63], ['6개월', 126], ['1년', 250]]) { if (b.length < len) continue; const x = channel(b, b.length - len, lab); if (x && (!ch || x.r2 > ch.r2)) ch = x; }
    const parts = [];
    if (ch) parts.push(ch.pos > 0.8 ? '채널 상단' : ch.pos < 0.2 ? '채널 하단' : '중간');
    const zs = zones(b, sw, Math.max(0, b.length - 250)).filter((z) => z.lo > c);
    parts.push(zs.length ? `위 저항 ${fmt(zs.sort((x, y) => x.lo - y.lo)[0].lo)} (${zs[0].n}번)` : '위 저항 없음');
    const w = aggregate(b, 'W'), tw = trendLines(w, swings(w, 3), Math.max(0, w.length - 60));
    const recent = (L) => L && L.cross != null && L.cross >= w.length - 8;
    if (recent(tw.down)) parts.push(`주봉 하락 추세선 돌파 (${md(w[tw.down.cross].t)})`);
    else if (recent(tw.up)) parts.push(`주봉 상승 추세선 이탈 (${md(w[tw.up.cross].t)})`);
    else {
      const td = trendLines(b, sw, Math.max(0, b.length - 160));
      if (td.down?.cross != null && td.down.cross >= b.length - 15) parts.push(`일봉 하락 추세선 돌파 (${md(b[td.down.cross].t)})`);
      else if (td.up?.cross != null && td.up.cross >= b.length - 15) parts.push(`일봉 상승 추세선 이탈 (${md(b[td.up.cross].t)})`);
    }
    const m50 = sma(b.map((x) => x.c), 50).at(-1), m150 = sma(b.map((x) => x.c), 150).at(-1), m200 = sma(b.map((x) => x.c), 200).at(-1);
    if (m50 && m150 && m200 && c > m50 && m50 > m150 && m150 > m200) parts.push('정배열');
    return parts.join(', ');
  }

  // ================================================================ 그리기
  let CUR = 'KRW';
  const fmt = (v) => v == null || !isFinite(v) ? '–' : CUR === 'KRW' ? Math.round(v).toLocaleString('ko-KR') : (+v).toFixed(v >= 100 ? 2 : 3);
  const md = (t) => `${+t.slice(5, 7)}/${+t.slice(8, 10)}`;
  const C = { bg: '#1B1B1F', grid: '#2A2A30', text: '#A9A9B3', strong: '#EDEDF0', up: '#F0485E', down: '#4C8DF6', line: '#EDEDF0', ch: 'rgba(255,255,255,.06)',
    ma: { 5: '#F2C94C', 10: '#F2994A', 20: '#EB6FA5', 50: '#FFFFFF', 100: '#B794F6', 150: '#4FD1C5', 200: '#8E8E98' }, cloudUp: 'rgba(56,178,172,.28)', cloudDn: 'rgba(237,137,54,.30)', zone: 'rgba(240,72,94,.16)', zoneS: 'rgba(76,141,246,.16)', bull: '#48BB78', bear: '#F0485E', vp: 'rgba(99,153,226,.55)', poc: '#90CDF4' };

  function draw(cv, A, st, hover) {
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    g.fillStyle = C.bg; g.fillRect(0, 0, W, H); g.font = '11px -apple-system,"Malgun Gothic",sans-serif';
    const { b, n, from } = A, AX = 62, padR = st.cloud ? 26 : 3; // 구름은 26봉 앞까지
    const vpW = st.vp ? Math.min(140, W * 0.13) : 0;
    const plotW = W - AX - vpW - 8, count = n - from + padR, bw = plotW / count;
    const X = (i) => 8 + (i - from + 0.5) * bw;
    const rsiH = st.rsi ? H * 0.17 : 0, volH = H * 0.11, top = 6, priceT = top + rsiH + (st.rsi ? 10 : 0), priceH = H - priceT - volH - 26;
    // 가격 범위
    let lo = Infinity, hi = -Infinity;
    for (let i = from; i < n; i++) { lo = Math.min(lo, b[i].l); hi = Math.max(hi, b[i].h); }
    if (st.cloud) for (let i = from; i < n + 26; i++) for (const s of [A.ich.A[i], A.ich.B[i]]) if (s != null) { lo = Math.min(lo, s); hi = Math.max(hi, s); }
    const padP = (hi - lo) * 0.06; lo -= padP; hi += padP;
    const Y = (p) => priceT + (1 - (p - lo) / (hi - lo)) * priceH;
    // 격자·가격축
    const step = niceStep((hi - lo) / 6);
    g.strokeStyle = C.grid; g.fillStyle = C.text; g.textAlign = 'left'; g.lineWidth = 1;
    for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) { const y = Math.round(Y(p)) + 0.5; g.beginPath(); g.moveTo(8, y); g.lineTo(W - AX, y); g.stroke(); g.fillText(fmt(p), W - AX + 6, y + 4); }
    // 날짜축
    g.textAlign = 'center';
    let lastLab = '';
    for (let i = from; i < n; i++) {
      const t = b[i].t, lab = st.tf === 'M' ? t.slice(0, 4) : (+t.slice(5, 7) === 1 ? t.slice(0, 4) : +t.slice(5, 7) + '월');
      const keyLab = st.tf === 'M' ? t.slice(0, 4) : t.slice(0, 7);
      if (keyLab !== lastLab && i > from) { const x = X(i); g.fillStyle = C.text; g.fillText(lab, x, H - 8); g.strokeStyle = C.grid; g.beginPath(); g.moveTo(Math.round(x) + 0.5, priceT); g.lineTo(Math.round(x) + 0.5, priceT + priceH); g.stroke(); }
      lastLab = keyLab;
    }
    g.save(); g.beginPath(); g.rect(8, priceT, plotW, priceH); g.clip();
    // 일목 구름
    if (st.cloud) {
      const { A: SA, B: SB } = A.ich;
      for (let i = Math.max(from, 1); i < n + 26; i++) {
        if (SA[i] == null || SB[i] == null || SA[i - 1] == null || SB[i - 1] == null) continue;
        g.fillStyle = SA[i] >= SB[i] ? C.cloudUp : C.cloudDn; g.beginPath();
        g.moveTo(X(i - 1), Y(SA[i - 1])); g.lineTo(X(i), Y(SA[i])); g.lineTo(X(i), Y(SB[i])); g.lineTo(X(i - 1), Y(SB[i - 1])); g.closePath(); g.fill();
      }
    }
    // 저항·지지대
    if (st.zones) for (const z of A.zs) {
      g.fillStyle = z.role === '지지' ? C.zoneS : C.zone; g.fillRect(8, Y(z.hi), plotW, Math.max(2, Y(z.lo) - Y(z.hi)));
      g.fillStyle = z.role === '지지' ? '#90B8F8' : '#F59AA6'; g.textAlign = 'left';
      g.fillText(`${z.role} ${z.n}번${z.note ? ` (${z.note})` : ''}`, 12, Y(z.hi) - 3);
      g.setLineDash([3, 3]); g.strokeStyle = z.role === '지지' ? '#90B8F8' : '#F59AA6'; g.beginPath(); g.moveTo(8, Y((z.lo + z.hi) / 2)); g.lineTo(8 + plotW, Y((z.lo + z.hi) / 2)); g.stroke(); g.setLineDash([]);
    }
    // 채널
    if (A.ch && A.ch.i0 >= from - 1) {
      const c = A.ch, m = (i) => c.a + c.s * i, x0 = X(Math.max(c.i0, from)), x1 = X(n - 1) + bw / 2, i0 = Math.max(c.i0, from);
      g.fillStyle = C.ch; g.beginPath(); g.moveTo(x0, Y(m(i0) + c.up)); g.lineTo(x1, Y(m(n - 1) + c.up)); g.lineTo(x1, Y(m(n - 1) + c.dn)); g.lineTo(x0, Y(m(i0) + c.dn)); g.closePath(); g.fill();
      g.strokeStyle = C.line; g.lineWidth = 1.6;
      for (const off of [c.up, c.dn]) { g.beginPath(); g.moveTo(x0, Y(m(i0) + off)); g.lineTo(x1, Y(m(n - 1) + off)); g.stroke(); }
      g.setLineDash([4, 4]); g.lineWidth = 1; g.strokeStyle = 'rgba(237,237,240,.45)'; g.beginPath(); g.moveTo(x0, Y(m(i0))); g.lineTo(x1, Y(m(n - 1))); g.stroke(); g.setLineDash([]);
      g.fillStyle = C.strong; g.textAlign = 'center'; g.fillText(`${c.label} 채널`, (x0 + x1) / 2, Y((m(i0) + m(n - 1)) / 2 + c.dn) + 18);
    } else if (A.ch) { /* 채널이 화면보다 길면 보이는 부분만 */
      const c = A.ch, m = (i) => c.a + c.s * i, x0 = X(from), x1 = X(n - 1) + bw / 2;
      g.strokeStyle = C.line; g.lineWidth = 1.6; for (const off of [c.up, c.dn]) { g.beginPath(); g.moveTo(x0, Y(m(from) + off)); g.lineTo(x1, Y(m(n - 1) + off)); g.stroke(); }
    }
    // 이동평균
    for (const p of [200, 150, 100, 50, 20, 10, 5]) {
      if (!st.ma[p]) continue; const a = A.ma[p]; g.strokeStyle = C.ma[p]; g.lineWidth = p >= 50 ? 1.6 : 1.2; g.beginPath(); let s = false;
      for (let i = from; i < n; i++) { if (a[i] == null) continue; const x = X(i), y = Y(a[i]); s ? g.lineTo(x, y) : g.moveTo(x, y); s = true; }
      g.stroke();
      const li = n - 1; if (a[li] != null) { g.fillStyle = C.ma[p]; g.textAlign = 'right'; g.fillText(`${p}일`, X(li) - 4, Y(a[li]) - 4); }
    }
    // 캔들
    for (let i = from; i < n; i++) {
      const k = b[i], x = X(i), up = k.c >= k.o, col = up ? C.up : C.down; g.strokeStyle = col; g.fillStyle = col;
      g.beginPath(); g.moveTo(Math.round(x) + 0.5, Y(k.h)); g.lineTo(Math.round(x) + 0.5, Y(k.l)); g.stroke();
      const w = Math.max(1, bw * 0.7), y1 = Y(Math.max(k.o, k.c)), y2 = Y(Math.min(k.o, k.c));
      g.fillRect(x - w / 2, y1, w, Math.max(1, y2 - y1));
    }
    // 스윙 고점 표시
    if (st.zones) { g.strokeStyle = '#F59AA6'; g.lineWidth = 1.2; for (const i of A.sw.hi) if (i >= from) { const z = A.zs.find((q) => b[i].h >= q.lo && b[i].h <= q.hi && q.role !== '지지'); if (!z) continue; g.beginPath(); g.arc(X(i), Y(b[i].h) - 6, 3.5, 0, 7); g.stroke(); } }
    // 추세선
    const tl = A.tl;
    const drawTL = (L, col, name) => {
      if (!L) return; const xA = X(L.i), yA = Y(L.p0), xB = X(n - 1) + bw, yB = Y(tl.at(L, n - 1 + 1));
      g.strokeStyle = col; g.lineWidth = 1.8; g.beginPath(); g.moveTo(xA, yA); g.lineTo(xB, yB); g.stroke();
      g.fillStyle = col; g.textAlign = 'right';
      g.fillText(L.cross != null ? `${name} ${name === '하락선' ? '돌파' : '이탈'} ${md(b[L.cross].t)}` : name, xB - 4, yB + (name === '하락선' ? -6 : 14));
    };
    if (st.trendUp) drawTL(tl.up, '#E2E8F0', '상승선');
    if (st.trendDown) drawTL(tl.down, '#E2E8F0', '하락선');
    // 다이버전스 (가격 위)
    if (st.rsi) for (const d of A.dv) { const yi = d.bull ? Y(b[d.i].l) + 12 : Y(b[d.i].h) - 12, yj = d.bull ? Y(b[d.j].l) + 12 : Y(b[d.j].h) - 12; arrow(g, X(d.i), yi, X(d.j), yj, d.bull ? C.bull : C.bear); if (d.j >= n - 40) { g.fillStyle = d.bull ? C.bull : C.bear; g.textAlign = 'center'; g.fillText(d.bull ? '상승 다이버전스' : '하락 다이버전스', X(d.j), yj + (d.bull ? 14 : -6)); } }
    g.restore();
    // 현재가 표시
    const lc = b[n - 1].c; g.fillStyle = C.strong; g.fillRect(W - AX + 1, Y(lc) - 8, AX - 2, 16); g.fillStyle = C.bg; g.textAlign = 'left'; g.font = 'bold 11px -apple-system,"Malgun Gothic",sans-serif'; g.fillText(fmt(lc), W - AX + 5, Y(lc) + 4);
    g.font = '11px -apple-system,"Malgun Gothic",sans-serif';
    g.strokeStyle = 'rgba(237,237,240,.35)'; g.beginPath(); g.moveTo(8, Math.round(Y(lc)) + 0.5); g.lineTo(W - AX, Math.round(Y(lc)) + 0.5); g.stroke();
    if (A.ch) for (const v of [A.ch.upper, A.ch.lower]) if (v > lo && v < hi) { g.fillStyle = C.text; g.fillText(fmt(v), W - AX + 6, Y(v) + 4); }
    // 매물대
    if (st.vp) {
      const vp = A.vp, mx = Math.max(...vp.vol), x0 = W - AX - vpW;
      g.fillStyle = 'rgba(255,255,255,.03)'; g.fillRect(x0, priceT, vpW, priceH);
      vp.vol.forEach((v, k) => { const y1 = Y(vp.lo + vp.step * (k + 1)), y2 = Y(vp.lo + vp.step * k); g.fillStyle = k === vp.poc ? C.poc : C.vp; g.fillRect(x0 + 2, y1 + 0.5, (v / mx) * (vpW - 6), Math.max(1, y2 - y1 - 1)); });
      g.fillStyle = C.poc; g.textAlign = 'left'; g.fillText(`매물대 최다 ${fmt(vp.pocPrice)}`, x0 + 4, priceT + priceH - 4);
    }
    // RSI
    if (st.rsi) {
      const r0 = top, Yr = (v) => r0 + (1 - v / 100) * rsiH;
      g.strokeStyle = C.grid; for (const v of [30, 70]) { g.beginPath(); g.moveTo(8, Yr(v)); g.lineTo(8 + plotW, Yr(v)); g.stroke(); g.fillStyle = C.text; g.textAlign = 'left'; g.fillText(String(v), W - AX + 6, Yr(v) + 4); }
      g.fillStyle = C.text; g.fillText('RSI(14)', 12, r0 + 12);
      g.strokeStyle = '#CBD5E0'; g.lineWidth = 1.2; g.beginPath(); let s = false;
      for (let i = from; i < n; i++) { if (A.R[i] == null) continue; const x = X(i), y = Yr(A.R[i]); s ? g.lineTo(x, y) : g.moveTo(x, y); s = true; } g.stroke();
      for (const d of A.dv) arrow(g, X(d.i), Yr(A.R[d.i]) + (d.bull ? 8 : -8), X(d.j), Yr(A.R[d.j]) + (d.bull ? 8 : -8), d.bull ? C.bull : C.bear);
    }
    // 거래량
    const v0 = priceT + priceH + 6; let vmax = 0; for (let i = from; i < n; i++) vmax = Math.max(vmax, b[i].v);
    for (let i = from; i < n; i++) { const h = (b[i].v / (vmax || 1)) * (volH - 6); g.fillStyle = b[i].c >= b[i].o ? 'rgba(240,72,94,.55)' : 'rgba(76,141,246,.55)'; g.fillRect(X(i) - Math.max(1, bw * 0.35), v0 + volH - h, Math.max(1, bw * 0.7), h); }
    g.fillStyle = C.text; g.textAlign = 'left'; g.fillText('거래량', 12, v0 + 10);
    // 마우스 오버
    if (hover != null && hover >= from && hover < n) {
      const x = X(hover); g.strokeStyle = 'rgba(255,255,255,.35)'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(x, top); g.lineTo(x, H - 20); g.stroke(); g.setLineDash([]);
    }
    return { X, bw, from, n };
  }
  function arrow(g, x1, y1, x2, y2, col) {
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1.6; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    const a = Math.atan2(y2 - y1, x2 - x1); g.beginPath(); g.moveTo(x2, y2); g.lineTo(x2 - 7 * Math.cos(a - 0.45), y2 - 7 * Math.sin(a - 0.45)); g.lineTo(x2 - 7 * Math.cos(a + 0.45), y2 - 7 * Math.sin(a + 0.45)); g.closePath(); g.fill();
  }
  function niceStep(r) { const p = Math.pow(10, Math.floor(Math.log10(r || 1))), m = r / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; }

  // ================================================================ 화면 (버튼 + 캔버스)
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function mount(el, data) {
    CUR = data.currency || 'KRW';
    const daily = toBars(data.bars || []);
    if (daily.length < 30) { el.innerHTML = '<p class="mute">차트를 그리기에 시세 자료가 부족해요.</p>'; return; }
    let saved = {}; try { saved = JSON.parse(localStorage.getItem('stocknote.ta') || '{}'); } catch {}
    const st = Object.assign({ tf: 'D', range: '1Y', view: 250, offset: 0, lines: 'auto', chLen: '6개월', trendUp: true, trendDown: true, zones: true, rsi: true, cloud: false, vp: false, ma: { 5: false, 10: false, 20: false, 50: true, 100: false, 150: true, 200: true } }, saved);
    st.offset = 0; st.view = RANGE_BARS[st.tf]?.[st.range] || 250;
    const save = () => { try { const { offset, view, ...keep } = st; localStorage.setItem('stocknote.ta', JSON.stringify(keep)); } catch {} };
    const sum = summarize(daily);
    el.innerHTML = `
      <div class="ta-wrap">
        <div class="ta-head"><div><div class="ta-sum">${esc(sum)}</div><div class="ta-tabs" data-g="tf"></div></div><div class="ta-tabs" data-g="range"></div></div>
        <div class="ta-info"></div><div class="ta-ohlc"></div>
        <div class="ta-body"><div class="ta-side"></div><canvas class="ta-cv" aria-label="기술적 분석 차트"></canvas></div>
        <p class="ta-note">차트를 좌우로 끌면 과거로 이동, 마우스 휠(휴대폰은 두 손가락)로 확대·축소해요. 자동으로 그린 선·구간은 과거 가격으로 계산한 참고용이에요.</p>
      </div>`;
    const $ = (s) => el.querySelector(s), cv = $('.ta-cv');
    let A = null, geo = null, hover = null;
    const btn = (label, on, attrs) => `<button type="button" class="ta-b${on ? ' on' : ''}" ${attrs}>${label}</button>`;
    function renderUI() {
      const ranges = Object.keys(RANGE_BARS[st.tf]); if (!ranges.includes(st.range)) { st.range = ranges.includes('1Y') ? '1Y' : ranges[0]; st.view = RANGE_BARS[st.tf][st.range]; }
      const RL = { '3M': '3개월', '6M': '6개월', '1Y': '1년', '2Y': '2년', '5Y': '5년' };
      $('[data-g=tf]').innerHTML = [['D', '일봉'], ['W', '주봉'], ['M', '월봉']].map(([k, l]) => btn(l, st.tf === k, `data-k="tf" data-v="${k}"`)).join('');
      const preset = st.offset === 0 && RANGE_BARS[st.tf][st.range] === st.view;
      $('[data-g=range]').innerHTML = ranges.map((k) => btn(RL[k], preset && st.range === k, `data-k="range" data-v="${k}"`)).join('')
        + `<span class="ta-gap"></span>${btn('◀', false, 'data-pan="-1" title="과거로"')}${btn('▶', false, 'data-pan="1" title="최근 쪽으로"')}${btn('－', false, 'data-zoom="1.4" title="축소(더 길게)"')}${btn('＋', false, 'data-zoom="0.7" title="확대(더 짧게)"')}${st.offset > 0 ? btn('최근으로', true, 'data-recent="1"') : ''}`;
      const chs = st.tf === 'M' ? ['6개월', '1년', '2년'] : ['3개월', '6개월', '1년'];
      if (!chs.includes(st.chLen)) st.chLen = chs[1];
      $('.ta-side').innerHTML = `
        <div class="ta-g">추세</div>
        ${btn('자동', st.lines === 'auto', 'data-k="lines" data-v="auto"')}
        ${btn('채널', st.lines === 'channel', 'data-k="lines" data-v="channel"')}
        ${st.lines === 'channel' ? `<div class="ta-sub">${chs.map((c) => btn(c, st.chLen === c, `data-k="chLen" data-v="${c}"`)).join('')}</div>` : ''}
        ${btn('상승선', st.trendUp, 'data-t="trendUp"')}${btn('하락선', st.trendDown, 'data-t="trendDown"')}
        ${btn('저항대', st.zones, 'data-t="zones"')}
        ${btn('선 없음', st.lines === 'none' && !st.trendUp && !st.trendDown, 'data-k="lines" data-v="none"')}
        <div class="ta-g">이평선</div>
        <div class="ta-grid">${[5, 10, 20, 50, 100, 150, 200].map((p) => btn(`<i style="background:${C.ma[p]}"></i>${p}일`, st.ma[p], `data-ma="${p}"`)).join('')}</div>
        ${btn('기본', false, 'data-reset="ma"')}
        <div class="ta-g">보조</div>
        ${btn('RSI', st.rsi, 'data-t="rsi"')}${btn('구름', st.cloud, 'data-t="cloud"')}${btn('매물대', st.vp, 'data-t="vp"')}`;
    }
    function infoLine() {
      const parts = [], b = A.b, c = b.at(-1).c;
      if (A.ch) {
        // 하락 채널은 상단 돌파까지, 상승 채널은 하단 이탈까지, 횡보는 둘 다
        const ch = A.ch, up = `상단 돌파까지 +${Math.max(0, ch.toUpper).toFixed(1)}%`, dn = `하단 이탈까지 ${Math.min(0, ch.toLower).toFixed(1)}%`;
        const dist = ch.kind === '하락' ? up : ch.kind === '상승' ? dn : `${dn} / ${up}`;
        parts.push(`<b>${ch.auto ? '자동 ' : ''}${esc(ch.label)} ${ch.kind} 채널</b> ${fmt(ch.lower)} ~ ${fmt(ch.upper)} · <b>${dist}</b>${ch.r2 < 0.5 ? ' · <span class="ta-dim">선에 잘 맞지 않아 참고만</span>' : ''}`);
      }
      const tfn = st.tf === 'D' ? '일봉' : st.tf === 'W' ? '주봉' : '월봉';
      const d = A.tl.down, u = A.tl.up;
      if (st.trendDown && d) parts.push(d.cross != null ? `<b>${tfn} 하락 추세선 돌파</b> ${fmt(A.tl.at(d, d.cross))} ${md(b[d.cross].t)}` : `${tfn} 하락 추세선 ${fmt(d.now)} (위 ${d.dist.toFixed(1)}%)`);
      if (st.trendUp && u) parts.push(u.cross != null ? `<b>${tfn} 상승 추세선 이탈</b> ${md(b[u.cross].t)}` : `<b>${tfn} 상승 추세선</b> ${fmt(u.now)} · 이탈까지 ${u.dist.toFixed(1)}%`);
      if (st.vp) parts.push(`매물대 최다 ${fmt(A.vp.pocPrice)}`);
      const span = `<span class="ta-dim">${esc(b[A.from].t)} ~ ${esc(b.at(-1).t)}${st.offset > 0 ? ' (과거 보는 중 · 선은 이 날짜 기준)' : ''}</span>`;
      $('.ta-info').innerHTML = (parts.join(' &nbsp;·&nbsp; ') || '<span class="ta-dim">선 없음</span>') + ' &nbsp;·&nbsp; ' + span;
    }
    function ohlc(i) {
      const b = A.b, k = b[i ?? A.n - 1]; if (!k) return; const ii = i ?? A.n - 1;
      const mas = [5, 10, 20, 50, 100, 150, 200].filter((p) => st.ma[p] && A.ma[p][ii] != null).map((p) => `<span style="color:${C.ma[p]}">${p}일 ${fmt(A.ma[p][ii])}</span>`).join(' ');
      const prev = b[ii - 1], chg = prev ? (k.c / prev.c - 1) * 100 : 0;
      $('.ta-ohlc').innerHTML = `${esc(k.t)} 시 ${fmt(k.o)} 고 ${fmt(k.h)} 저 ${fmt(k.l)} 종 <b>${fmt(k.c)}</b> <span style="color:${chg >= 0 ? C.up : C.down}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span> 거래량 ${Math.round(k.v).toLocaleString('ko-KR')}${A.R[ii] != null ? ` RSI ${A.R[ii].toFixed(1)}` : ''} ${mas}`;
    }
    function redraw() { A = analyze(daily, st); renderUI(); infoLine(); geo = draw(cv, A, st, hover); ohlc(hover); }
    el.addEventListener('click', (e) => {
      const t = e.target.closest('button'); if (!t) return;
      if (t.dataset.pan) { st.offset = Math.max(0, (st.offset || 0) - Math.round(+t.dataset.pan * st.view * 0.25)); }
      else if (t.dataset.zoom) { st.view = Math.round(Math.max(20, Math.min(A.total, st.view * +t.dataset.zoom))); }
      else if (t.dataset.recent) { st.offset = 0; }
      else if (t.dataset.k) {
        st[t.dataset.k] = t.dataset.v;
        if (t.dataset.k === 'lines' && t.dataset.v === 'none') { st.trendUp = false; st.trendDown = false; }
        if (t.dataset.k === 'range') { st.view = RANGE_BARS[st.tf][st.range]; st.offset = 0; }
        if (t.dataset.k === 'tf') { const r = Object.keys(RANGE_BARS[st.tf]); if (!r.includes(st.range)) st.range = r.includes('1Y') ? '1Y' : r[0]; st.view = RANGE_BARS[st.tf][st.range]; st.offset = 0; }
      }
      else if (t.dataset.t) st[t.dataset.t] = !st[t.dataset.t];
      else if (t.dataset.ma) st.ma[t.dataset.ma] = !st.ma[t.dataset.ma];
      else if (t.dataset.reset) st.ma = { 5: false, 10: false, 20: false, 50: true, 100: false, 150: true, 200: true };
      hover = null; save(); redraw();
    });
    // 끌어서 좌우 이동(마우스·손가락), 휠·핀치로 확대/축소
    let raf = 0; const later = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; redraw(); }); };
    const ptrs = new Map(); let drag = null, pinch = null;
    cv.addEventListener('pointerdown', (e) => {
      ptrs.set(e.pointerId, e.clientX); cv.setPointerCapture(e.pointerId);
      if (ptrs.size === 1) drag = { x: e.clientX, off: st.offset, moved: false };
      if (ptrs.size === 2) { const xs = [...ptrs.values()]; pinch = { d: Math.abs(xs[0] - xs[1]) || 1, view: st.view }; drag = null; }
    });
    cv.addEventListener('pointermove', (e) => {
      if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, e.clientX);
      if (pinch && ptrs.size === 2) { const xs = [...ptrs.values()], d = Math.abs(xs[0] - xs[1]) || 1; st.view = Math.round(Math.max(20, Math.min(A.total, pinch.view * pinch.d / d))); hover = null; later(); return; }
      if (drag && geo) {
        const dx = e.clientX - drag.x; if (Math.abs(dx) > 3) drag.moved = true;
        if (drag.moved) { const off = Math.max(0, drag.off + Math.round(dx / geo.bw)); if (off !== st.offset) { st.offset = off; hover = null; later(); } cv.style.cursor = 'grabbing'; return; }
      }
      if (!geo || e.pointerType === 'touch') return;
      const r = cv.getBoundingClientRect(), x = e.clientX - r.left;
      const i = Math.round(geo.from + (x - 8) / geo.bw - 0.5); const h = i >= geo.from && i < geo.n ? i : null;
      if (h !== hover) { hover = h; geo = draw(cv, A, st, hover); ohlc(hover); }
    });
    const up = (e) => { ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = null; if (!ptrs.size) { drag = null; cv.style.cursor = 'grab'; renderUI(); } };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('pointerleave', () => { if (!drag) { hover = null; geo = draw(cv, A, st, null); ohlc(null); } });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { st.offset = Math.max(0, st.offset + Math.round(-e.deltaX / (geo?.bw || 4))); }
      else st.view = Math.round(Math.max(20, Math.min(A.total, st.view * (e.deltaY > 0 ? 1.12 : 0.89))));
      hover = null; later();
    }, { passive: false });
    cv.style.cursor = 'grab';
    const ro = new ResizeObserver(() => { if (A) geo = draw(cv, A, st, hover); }); ro.observe(cv);
    redraw();
  }

  window.TA = { mount, analyze, summarize, toBars, aggregate };
})();
