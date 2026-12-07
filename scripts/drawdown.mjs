// QQQ·SPY 가 고점(캔들 몸통 윗부분 최고값) 대비 5% 단위로 내려갈 때마다 텔레그램으로 알려요.
//   node scripts/drawdown.mjs          미국 정규장 중이면 확인해서 새 구간이면 보냄
//   node scripts/drawdown.mjs --print  지금 상태만 출력 (보내지 않음, 장 시간 무관)
// 규칙
//   · 고점 = 최근 10년 일봉 몸통 윗부분(시가·종가 중 큰 값)의 최고값. 윗꼬리는 안 봄 (장중 가격이 그보다 높아지면 그 값으로 갱신)
//   · -5%, -10%, -15% … 처음 넘을 때 한 번씩 알림. 여러 구간을 한 번에 넘으면 한 번에 알림
//   · 다시 그 구간보다 2.5%p 이상 회복했다가 또 내려가면 다시 알림 (같은 선에서 오락가락하는 알림 방지)
//   · 새 고점을 쓰면 처음부터 다시 셈
// 자료: 야후 파이낸스 (공개 시세). 상태는 data/drawdown.json (공개 시장 자료만, 바뀔 때만 저장)

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV = process.env;
const FILE = path.join(ROOT, 'data', 'drawdown.json');
const PRINT = process.argv.includes('--print');
const SYMBOLS = ['QQQ', 'SPY'];
const STEP = 5, HYST = 2.5;
const log = (...a) => console.log('[drawdown]', ...a);

async function quote(sym) {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=10y&interval=1d`, { signal: AbortSignal.timeout(30000), headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!r.ok) throw new Error(`야후 ${sym} HTTP ${r.status}`);
  const res = (await r.json()).chart?.result?.[0];
  if (!res?.timestamp) throw new Error(`야후 ${sym} 자료 없음`);
  const m = res.meta, off = m.gmtoffset || 0, { open, close } = res.indicators.quote[0];
  let high = 0, highDate = null;
  // 고점 = 캔들 몸통 윗부분(시가·종가 중 큰 값)의 최고값. 윗꼬리(장중 고가)는 안 봄
  res.timestamp.forEach((t, i) => { const top = Math.max(open[i] ?? 0, close[i] ?? 0); if (top > high) { high = top; highDate = new Date((t + off) * 1000).toISOString().slice(0, 10); } });
  const reg = m.currentTradingPeriod?.regular || {};
  const now = Date.now() / 1000;
  return { sym, price: m.regularMarketPrice, time: m.regularMarketTime, high, highDate, open: reg.start && now >= reg.start && now <= reg.end + 600 };
}

const stepOf = (dd) => Math.max(0, Math.floor(-dd / STEP + 1e-9)); // dd: -16.0 → 3
const usd = (v) => '$' + v.toFixed(2);

async function send(text) {
  const r = await fetch(`https://api.telegram.org/bot${ENV.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: ENV.TELEGRAM_CHAT_ID, text, parse_mode: 'HTML', disable_web_page_preview: true }),
  });
  if (!r.ok) throw new Error(`텔레그램 전송 실패 ${r.status} ${(await r.text()).slice(0, 150)}`);
}

async function main() {
  const alerts = JSON.parse(await fs.readFile(path.join(ROOT, 'config', 'alerts.json'), 'utf8').catch(() => '{}'));
  const prev = JSON.parse(await fs.readFile(FILE, 'utf8').catch(() => '{}'));
  const state = { symbols: { ...(prev.symbols || {}) } };
  const qs = [];
  for (const s of SYMBOLS) qs.push(await quote(s));

  if (PRINT) {
    for (const q of qs) {
      const st = state.symbols[q.sym] || {}, high = Math.max(q.high, st.high || 0), dd = (q.price / high - 1) * 100;
      console.log(`${q.sym} ${usd(q.price)} · 고점 ${usd(high)}(${st.high > q.high ? st.highDate : q.highDate}) 대비 ${dd.toFixed(1)}% · 알린 구간 -${(st.step ?? stepOf(dd)) * STEP}% · 다음 알림 -${((st.step ?? stepOf(dd)) + 1) * STEP}% · 정규장 ${q.open ? '중' : '아님'}`);
    }
    return;
  }
  if (!qs.some((q) => q.open)) { log('미국 정규장 시간이 아니에요'); return; }

  const msgs = [];
  let changed = false;
  for (const q of qs) {
    if (!q.open || !(q.price > 0)) continue;
    const old = state.symbols[q.sym];
    let high = +q.high.toFixed(2), highDate = q.highDate;
    if (old?.high > high) { high = old.high; highDate = old.highDate; }
    if (q.price > high) { high = +q.price.toFixed(2); highDate = new Date((q.time - 18000) * 1000).toISOString().slice(0, 10); }
    const dd = (q.price / high - 1) * 100, now = stepOf(dd);
    // 처음 실행이거나 새 고점이면 지금 구간부터 셈 (알림 없이)
    let step = !old || high > old.high ? now : old.step;
    if (now > step) {
      msgs.push([
        `📉 <b>${q.sym} 고점 대비 -${now * STEP}% 넘음</b>`,
        `지금 ${usd(q.price)} (<b>${dd.toFixed(1)}%</b>)`,
        `고점 ${usd(high)} (${highDate} 몸통 윗부분)`,
        `다음 알림 -${(now + 1) * STEP}% (${usd(high * (1 - (now + 1) * STEP / 100))})`,
      ].join('\n'));
      step = now;
    } else if (step > 0 && -dd < step * STEP - HYST) {
      step = Math.max(0, Math.floor((-dd + HYST) / STEP)); // 충분히 회복하면 다시 알릴 수 있게
    }
    const next = { high, highDate, step };
    if (!old || old.high !== next.high || old.step !== next.step) { state.symbols[q.sym] = next; changed = true; }
  }
  if (changed) await fs.writeFile(FILE, JSON.stringify({ updatedAt: new Date().toISOString(), rule: `고점(캔들 몸통 윗부분) 대비 ${STEP}% 단위`, ...state }, null, 1));
  if (!msgs.length) { log('새로 넘은 구간 없음'); return; }
  if (alerts.drawdown === false) { log('고점 하락 알림이 꺼져 있어요'); return; }
  if (!ENV.TELEGRAM_BOT_TOKEN || !ENV.TELEGRAM_CHAT_ID) { log('텔레그램 설정 없음'); return; }
  await send(msgs.join('\n\n') + '\n\n<i>자료: 야후 파이낸스 · 고점은 캔들 몸통 윗부분 기준</i>');
  log('텔레그램으로 보냈어요');
}

main().catch((e) => { console.error('[drawdown] 실패:', e.message); process.exit(1); });
