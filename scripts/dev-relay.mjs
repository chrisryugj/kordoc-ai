/**
 * 화면 검증용 중계기 — 브라우저에서 띄운 실제 프론트를 진짜 사이드카(설치본과 같은 번들)에 붙인다.
 *
 * Tauri 창이 아닌 헤드리스 브라우저에서는 invoke 가 없으니, 프론트의 목(mock) 계층이 `?relay=<주소>` 일 때
 * Tauri 명령을 이 서버로 넘긴다. 사이드카 알림(progress·ai_token·watch_event)은 SSE 로 돌려준다.
 *
 *   POST /invoke   { cmd, args }  → { ok:true, result } | { ok:false, error }
 *   GET  /events   SSE: event=<Tauri 이벤트 이름>, data=<payload JSON>
 *   POST /dialog   { queue: [경로|경로배열|null, …], reset? }  — 다음 파일 대화상자 응답들을 미리 넣어 둔다(테스트용). reset 이면 남은 응답을 비우고
 *   POST /emit     { event, payload }  — Rust 가 내보내는 이벤트(open-files·deep-link) 흉내
 *   POST /log      { clear? }  — 화면이 부른 창·알림 명령(shell_show·shell_quick_done·알림) 기록 (우클릭 빠른 동작 시험용)
 *
 * 사용: node scripts/dev-relay.mjs [--port 7717] [--data <앱 데이터 폴더>]
 *   기본 저장 폴더(convert.output_dir)는 settings.json 에 정해 둔 것이 없으면 <데이터 폴더>/결과
 *   사이드카: node-sidecar/dist/bundle.mjs (동봉 Node 우선), 없으면 dist/main.js (시스템 Node)
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const arg = (name, def) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : def;
};
const PORT = Number(arg('--port', '7717'));
const DATA = arg('--data', mkdtempSync(join(tmpdir(), 'kordoc-relay-data-')));
// 개발 중계기 전용: 기본 저장 폴더를 데이터 폴더 아래 '결과' 로 (E2E 가 사용자 문서 폴더의 'KorDoc AI 결과' 에 쓰지 않게).
// settings.json 에 저장 폴더를 이미 정해 두었으면 그대로 둔다. 앱(Tauri) 동작은 바꾸지 않는다
{
  const file = join(DATA, 'settings.json');
  try {
    const cur = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : { version: 2 };
    if (cur && typeof cur === 'object' && !(cur.convert && typeof cur.convert === 'object' && 'output_dir' in cur.convert)) {
      cur.convert = { ...(cur.convert ?? {}), output_dir: join(resolve(DATA), '결과') };
      mkdirSync(DATA, { recursive: true });
      writeFileSync(file, JSON.stringify(cur, null, 2));
    }
  } catch (err) {
    console.warn(`[relay] 기본 저장 폴더를 정하지 못했습니다 (${err.message}). 결과가 문서 폴더에 쓰일 수 있습니다`);
  }
}
const sidecarDir = resolve('node-sidecar');
const bundledNode = resolve('src-tauri', 'resources', 'node', process.platform === 'win32' ? 'node.exe' : 'node');
const useBundle = existsSync(join(sidecarDir, 'dist', 'bundle.mjs')) && existsSync(join(sidecarDir, 'dist', 'node_modules'));
const nodeBin = useBundle && existsSync(bundledNode) ? bundledNode : process.execPath;
const entry = useBundle ? 'dist/bundle.mjs' : 'dist/main.js';

// KORDOC_EDITOR_DEV: 화면이 개발 서버(127.0.0.1)에서 뜨므로 한글 편집기 중계 페이지가 그 출처를 부모로 받게 한다 (설치본 엔진은 받지 않는다)
const child = spawn(nodeBin, [entry], {
  cwd: sidecarDir,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, KORDOC_AI_DATA_DIR: DATA, KORDOC_EDITOR_DEV: '1' },
});
console.log(`[relay] 사이드카 ${nodeBin} ${entry} (데이터 ${DATA})`);

let nextId = 1;
const pending = new Map();
const clients = new Set();
const dialogQueue = [];

function broadcast(event, payload) {
  const line = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) res.write(line);
}

let buf = '';
child.stdout.on('data', (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id == null && msg.method) {
      if (msg.method === 'progress') broadcast('pipeline:progress', msg.params);
      broadcast('sidecar:notify', { method: msg.method, params: msg.params });
      continue;
    }
    const p = pending.get(msg.id);
    if (!p) continue;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message));
    else p.resolve(msg.result);
  }
});
child.stderr.on('data', (d) => {
  for (const line of String(d).split('\n')) if (line.trim()) broadcast('sidecar:log', line);
});
child.on('exit', (code) => {
  console.error(`[relay] 사이드카 종료 (code ${code})`);
  for (const p of pending.values()) p.reject(new Error('Sidecar process closed'));
  pending.clear();
});

function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolveP, rejectP) => {
    pending.set(id, { resolve: resolveP, reject: rejectP });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} })}\n`);
  });
}

/** 창·알림 명령 기록 (화면이 창 없이 돌았는지, 알림을 냈는지 시험이 본다) */
const shellLog = [];

/** Tauri 명령 흉내 — Rust 쪽 명령 이름 그대로 */
async function invoke(cmd, args = {}) {
  switch (cmd) {
    case 'shell_show':
    case 'shell_quick_done':
    case 'plugin:notification|notify':
      shellLog.push({ cmd, args, at: Date.now() });
      return null;
    // 시스템 알림 켜짐 (끈 PC 를 시험할 땐 KORDOC_RELAY_TOAST=off)
    case 'shell_toast_ok':
      return process.env.KORDOC_RELAY_TOAST !== 'off';
    case 'sidecar_call':
      if (args.method === 'cancel') {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'cancel', params: args.params ?? {} })}\n`);
        return { cancelled: true };
      }
      return rpc(args.method, args.params);
    case 'sidecar_status':
      return child.exitCode == null ? 'ready' : { error: '프로세스 종료됨' };
    case 'sidecar_start':
      return null;
    case 'get_settings':
      return rpc('get_settings', {});
    case 'update_settings':
      return rpc('update_settings', args.settings ?? args);
    case 'shell_menu_status':
    case 'shell_menu_install':
    case 'shell_menu_uninstall':
      return { supported: false, installed: false, kind: 'none' };
    case 'shell_take_pending':
      return []; // 꺼진 앱으로 들어온 우클릭·주소 동작 대기열 (개발 중계엔 없다)
    case 'plugin:dialog|open':
    case 'plugin:dialog|save':
      return dialogQueue.length ? dialogQueue.shift() : null;
    default:
      throw new Error(`중계기가 모르는 명령: ${cmd}`);
  }
}

const readBody = (req) => new Promise((r) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => r(s ? JSON.parse(s) : {})); });

/** 이 PC 의 화면(vite)·시험 스크립트만 — 아무 웹 페이지나 엔진 전체(파일 읽기·쓰기)를 부르지 못하게.
 *  Host 가 이 주소가 아니면(DNS 리바인딩) 거절, 브라우저 출처(Origin)는 localhost·127.0.0.1 만(시험 스크립트는 Origin 이 없다),
 *  POST 는 JSON 만(다른 출처 브라우저는 사전 요청을 거쳐야 해서 여기서 막힌다) */
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const LOCAL_HOST = new RegExp(`^(localhost|127\\.0\\.0\\.1):${PORT}$`);

createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (!LOCAL_HOST.test(req.headers.host ?? '') || (origin && !LOCAL_ORIGIN.test(origin))) return res.writeHead(403).end();
  if (origin) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'origin');
  }
  res.setHeader('access-control-allow-headers', 'content-type');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  if (req.method === 'POST' && !/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return res.writeHead(415).end();
  if (req.url === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(': ok\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (req.method !== 'POST') return res.writeHead(404).end();
  const body = await readBody(req);
  const send = (obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.url === '/invoke') {
    try { send({ ok: true, result: await invoke(body.cmd, body.args) }); } catch (e) { send({ ok: false, error: e.message }); }
    return;
  }
  if (req.url === '/dialog') {
    if (body.reset) dialogQueue.length = 0; // 앞 실행에서 못 쓴 응답이 다음 대화상자로 새지 않게
    dialogQueue.push(...(body.queue ?? []));
    return send({ ok: true, queued: dialogQueue.length });
  }
  if (req.url === '/emit') { broadcast(body.event, body.payload); return send({ ok: true }); }
  if (req.url === '/log') { const log = [...shellLog]; if (body.clear) shellLog.length = 0; return send({ ok: true, log }); }
  res.writeHead(404).end();
}).listen(PORT, '127.0.0.1', () => console.log(`[relay] http://127.0.0.1:${PORT}`));

process.on('SIGTERM', () => { child.kill(); process.exit(0); });
process.on('SIGINT', () => { child.kill(); process.exit(0); });
