// 매도 내역 → 구글 스프레드시트 실현(한국)·실현(미국) 탭에 기존과 같은 형식으로 추가
//   node scripts/sheet-realized.mjs          추가하고 텔레그램으로 알림 (평일 20:10, local/run.mjs 가 동기화 뒤 실행)
//   node scripts/sheet-realized.mjs --dry    시트에 쓰지 않고 넣을 행만 출력
// · 마지막 행 뒤만 보지 않고 최근 14일 매도분을 시트와 (매도일·종목·수량)으로 대조해서 빠진 것(NXT 체결 등)을 채워요
// · 매수단가는 증권사 매입단가, 매수일은 최초 매수일(없으면 시트에서 같은 종목·같은 단가 행의 매수일)
// 설정: local/sheet.json {spreadsheetId, since, kr:{sheet,sheetId}, us:{sheet,sheetId}} / 키: local/google-key.json (서비스 계정, 깃허브에 안 올림)

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.STOCKNOTE_LOCAL ||= '1';
process.env.STOCKNOTE_CONFIG ||= path.join(ROOT, 'local', 'config.json');
const DRY = process.argv.includes('--dry');
const ENV = process.env;
const kstToday = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const serial = (ymd) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) / 86400000 + 25569;
const fromSerial = (n) => new Date((n - 25569) * 86400000).toISOString().slice(0, 10);
const norm = (s) => String(s ?? '').replace(/[\b\s]/g, '').toUpperCase();
const won = (n) => Math.round(n).toLocaleString('ko-KR');

// ---------------------------------------------------------------- 구글 시트 API (서비스 계정 JWT)
let TOKEN = null;
async function token() {
  if (TOKEN) return TOKEN;
  const key = JSON.parse(await fs.readFile(path.join(ROOT, 'local', 'google-key.json'), 'utf8'));
  const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' });
  const body = b64({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const sig = crypto.createSign('RSA-SHA256').update(`${head}.${body}`).sign(key.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }) });
  const j = await r.json();
  if (!j.access_token) throw new Error(`구글 인증 실패: ${j.error_description || j.error || r.status}`);
  return (TOKEN = j.access_token);
}
async function sheets(id, p, { method = 'GET', body } = {}) {
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${id}${p}`, {
    method, headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`시트 ${method} ${r.status}: ${j.error?.message || ''}${r.status === 403 ? ' (시트를 서비스 계정 이메일과 편집자로 공유했는지 확인)' : ''}`);
  return j;
}
const A1 = (sheet, range) => encodeURIComponent(`'${sheet}'!${range}`);

// 시트의 기존 행 읽기 → {last: 마지막 데이터 행 번호, rows:[{row, buy, sell, name, buyPrice, qty}]}
async function readTab(id, tab, isUS) {
  const j = await sheets(id, `/values/${A1(tab.sheet, isUS ? 'B1:K5000' : 'B1:J5000')}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
  const rows = [];
  let last = 2;
  (j.values || []).forEach((v, i) => {
    const row = i + 1;
    if (row < 3 || typeof v[1] !== 'number') return;
    last = row;
    rows.push(isUS ? { row, buy: v[0], sell: v[1], name: norm(v[3] || v[2]), buyPrice: v[4], qty: v[9] }
      : { row, buy: v[0], sell: v[1], name: norm(v[5]), buyPrice: v[2], qty: v[8] });
  });
  return { last, rows };
}

// ---------------------------------------------------------------- 행 만들기
function krRow(r, n) {
  return [r.buySerial ?? '', r.sellSerial, r.buyPrice, r.sellPrice, `=L${n}/K${n}-1`, r.name, `=(L${n})/K${n}-1`, `=(C${n}-B${n})&"일"`, r.qty,
    '=D:D*J:J', '=E:E*J:J', 'O', '', `=L${n}-K${n}-L${n}*0.2%`];
}
function usRow(r, n) {
  return [r.buySerial ?? '', r.sellSerial, r.name, r.name, r.buyPrice, r.sellPrice, `=M${n}/L${n}-1`, `=(M${n})/L${n}-1`, `=(C${n}-B${n})&"일"`, r.qty,
    '=F:F*K:K', '=G:G*K:K', 'O', '', `=M${n}-L${n}`,
    `=if(P${n}="한국",iferror(vlookup(L${n},'국내전종목실시간'!K:M,2,0),vlookup(L${n},'국내전종목실시간'!N:P,2,0)),googlefinance(E${n}))`];
}

async function main() {
  const cfg = JSON.parse(await fs.readFile(path.join(ROOT, 'local', 'sheet.json'), 'utf8'));
  const id = cfg.spreadsheetId;
  const from = [cfg.since || '2000-01-01', new Date(Date.now() + 9 * 3600000 - 14 * 86400000).toISOString().slice(0, 10)].sort().at(-1);
  const { realizedRows } = await import('../pc-sync/bot.mjs');
  const all = (await realizedRows({ from })).rows.filter((r) => r.qty > 0).sort((a, b) => a.date.localeCompare(b.date));

  const report = [];
  for (const isUS of [false, true]) {
    const tab = isUS ? cfg.us : cfg.kr;
    const src = all.filter((r) => (isUS ? !!r.usd : /^\d{6}$/.test(r.code || '') && !r.usd));
    if (!src.length) continue;
    const { last, rows: have } = await readTab(id, tab, isUS);
    const keys = new Set(have.map((h) => `${h.sell}|${h.name}|${h.qty}`));
    const add = [];
    for (const r of src) {
      const name = isUS ? r.code : r.name;
      const sellSerial = serial(r.date);
      if (keys.has(`${sellSerial}|${norm(name)}|${r.qty}`)) continue;
      const buyPrice = isUS ? Math.round(r.usd.buyPrice * 100) / 100 : (r.buyPrice || Math.round((r.sellAmt - r.pl) / r.qty));
      const sellPrice = isUS ? Math.round(r.usd.sellPrice * 100) / 100 : Math.round(r.sellAmt / r.qty);
      // 매수일: 최초 매수일 → 없으면 시트에서 같은 종목·같은 매수단가 행 중 가장 최근 행의 매수일
      let buySerial = /^\d{4}-\d{2}-\d{2}$/.test(r.firstBuy || '') ? serial(r.firstBuy) : null;
      if (buySerial == null) {
        const tol = isUS ? 0.011 : 1.01;
        const m = have.filter((h) => h.name === norm(name) && typeof h.buy === 'number' && Math.abs((h.buyPrice || 0) - buyPrice) <= tol).at(-1);
        if (m) buySerial = m.buy;
      }
      add.push({ name, qty: r.qty, buyPrice, sellPrice, sellSerial, buySerial, date: r.date });
      keys.add(`${sellSerial}|${norm(name)}|${r.qty}`);
    }
    if (!add.length) continue;
    const start = last + 1, end = last + add.length;
    const values = add.map((r, i) => (isUS ? usRow(r, start + i) : krRow(r, start + i)));
    report.push({ isUS, tab: tab.sheet, start, end, add });
    if (DRY) continue;
    await sheets(id, `/values/${A1(tab.sheet, `B${start}:${isUS ? 'Q' : 'O'}${end}`)}?valueInputOption=USER_ENTERED`, { method: 'PUT', body: { values } });
    // 윗행 서식(날짜·%·통화)을 새 행에 복사
    await sheets(id, ':batchUpdate', { method: 'POST', body: { requests: [{ copyPaste: {
      source: { sheetId: tab.sheetId, startRowIndex: last - 1, endRowIndex: last, startColumnIndex: 1, endColumnIndex: isUS ? 18 : 16 },
      destination: { sheetId: tab.sheetId, startRowIndex: start - 1, endRowIndex: end, startColumnIndex: 1, endColumnIndex: isUS ? 18 : 16 },
      pasteType: 'PASTE_FORMAT' } }] } });
  }

  if (!report.length) { console.log(`[sheet] ${from} 이후 새로 넣을 매도 내역이 없어요`); return; }
  const lines = [`<b>📒 실현 시트 정리</b>  ${kstToday().slice(5).replace('-', '/')}${DRY ? ' (미리보기)' : ''}`];
  for (const t of report) {
    lines.push('', `<b>${t.tab}</b> ${t.start}~${t.end}행 · ${t.add.length}건`);
    for (const r of t.add) {
      const p = (x) => (t.isUS ? `$${x.toFixed(2)}` : won(x));
      const pct = ((r.sellPrice / r.buyPrice - 1) * 100).toFixed(2);
      lines.push(`• ${r.date.slice(5).replace('-', '/')} ${r.name} ${r.qty}주 · ${p(r.buyPrice)}→${p(r.sellPrice)} (${pct > 0 ? '+' : ''}${pct}%)${r.buySerial == null ? ' ⚠️매수일 모름' : ''}`);
    }
  }
  if (report.some((t) => t.add.some((r) => r.buySerial == null))) lines.push('', '⚠️ 매수일을 못 찾은 행은 매수일 칸을 비워뒀어요. 직접 채워주세요.');
  const text = lines.join('\n');
  console.log(text.replace(/<[^>]+>/g, ''));
  if (DRY) return;
  if (!ENV.TELEGRAM_BOT_TOKEN || !ENV.TELEGRAM_CHAT_ID) return;
  await fetch(`https://api.telegram.org/bot${ENV.TELEGRAM_BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: ENV.TELEGRAM_CHAT_ID, text, parse_mode: 'HTML', disable_web_page_preview: true }) });
}

main().then(() => process.exit(0)).catch((e) => { console.error('[sheet] 실패:', e.message); process.exit(1); });
