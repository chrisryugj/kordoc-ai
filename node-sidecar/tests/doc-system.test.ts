/** 시스템·감시·OCR 등록 — models_status/import·detect/install_mcp_config(가짜 HOME)·watch_*·ocr·메서드 목록 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { call, makePng, sample, setupEnv } from './doc-helpers.js';
import { sendNotification } from '../src/infra/progress.js';
import { APP_VERSION, ocrModelsReady } from '../src/core/system/index.js';
import { kordocMcpPath } from '../src/core/kordoc-cli.js';
import { removeMcpConfig, withTomlServer } from '../src/core/mcp-setup/index.js';

describe('withTomlServer (Codex config.toml)', () => {
  const env = { A: '1' };
  // 엔진 경로에도 kordoc-ai 가 들어 있어 표 머리만 센다 (따옴표 키·머리 뒤 주석은 사용자가 쓴 그대로 둔다)
  const ours = (t: string) => (t.match(/^\[mcp_servers\.(?:kordoc-ai|'kordoc-ai'|"kordoc-ai")\](?:\s*#.*)?$/gm) ?? []).length;
  it('표는 그 자리에서 command·args·env 만 바꾸고, 표 밖에 따로 적힌 점 키·인라인은 빼서 한 번만 남긴다', () => {
    const src = [
      'model = "o4"',
      'mcp_servers.kordoc-ai.command = "dotted-root"',
      '',
      "[mcp_servers.'kordoc-ai'] # 손으로 넣음",
      'command = "old"',
      'args = [',
      '  ["nested"],',
      '  "b",',
      ']',
      '[mcp_servers.kordoc-ai.env]',
      'X = "1"',
      '',
      '[mcp_servers]',
      'kordoc-ai = { command = "inline" }',
      'other = { command = "keep-inline" }',
      '',
      '[mcp_servers.other2]',
      'args = ["[x]"]',
    ].join('\n');
    const out = withTomlServer(src, env);
    expect(out).toContain('model = "o4"');
    expect(out).toContain('other = { command = "keep-inline" }');
    expect(out).toContain('[mcp_servers.other2]\nargs = ["[x]"]');
    expect(out).not.toMatch(/dotted-root|"old"|nested|"b",|inline" }\nother/);
    expect(out).not.toContain('command = "inline"');
    expect(ours(out)).toBe(1);
    // env 하위 표로 적었으면 그 표에 우리 열쇠를 쓰고, 사용자가 넣은 열쇠(X)는 둔다 (51차: 다시 연결이 사용자 설정을 지웠다)
    expect(out).toContain('[mcp_servers.kordoc-ai.env]\nA = "1"\nX = "1"');
    // 다시 돌려도 우리 표는 하나
    expect(ours(withTomlServer(out, env))).toBe(1);
  });
});

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const BUNDLED_MODELS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'models', 'ppocr');
let env: ReturnType<typeof setupEnv>;

beforeAll(() => {
  env = setupEnv();
});

describe('models_status·models_import', () => {
  it.skipIf(!existsSync(join(BUNDLED_MODELS, 'det.onnx')))('파일만 모아 둔 폴더에서 가져오기 (SHA-256 검증) → 준비됨', async () => {
    const prev = process.env.KORDOC_MODEL_CACHE;
    process.env.KORDOC_MODEL_CACHE = join(env.base, 'models');
    try {
      // 빈 캐시에서 상태를 보면 설치본의 모델로 채우므로(66차) 가져오기 전에는 상태를 묻지 않는다
      expect(existsSync(join(env.base, 'models', 'ppocr', 'det.onnx'))).toBe(false);
      const r = await call('models_import', { dir: BUNDLED_MODELS });
      expect(r.imported).toEqual(expect.arrayContaining(['ppocr/det.onnx', 'ppocr/rec_korean.onnx', 'ppocr/rec_korean.yml']));
      const s = await call('models_status');
      expect(s.ocr).toEqual({ ready: true, dir: join(env.base, 'models', 'ppocr') });
      expect(s.formula.ready).toBe(false);
      await expect(call('models_import', { dir: env.work })).rejects.toThrow(/가져올 모델 파일이 없습니다/);
    } finally {
      // undefined 를 넣으면 문자열 "undefined" 가 되어 레포에 undefined/ 폴더가 생긴다
      if (prev === undefined) delete process.env.KORDOC_MODEL_CACHE; else process.env.KORDOC_MODEL_CACHE = prev;
    }
  }, 60_000);
});

describe('detect_mcp_env·install_mcp_config (가짜 HOME)', () => {
  it('동봉 Node + 엔진 번들 --mcp, npx 없음, 주석 설정은 백업, 못 읽는 설정은 그대로, 예전 kordoc 항목 정리, Codex TOML', async () => {
    const home = join(env.base, 'home');
    // Zed 설정 자리: Windows %APPDATA%Zed, 그 밖 ~/.config/zed
    const zedDir = process.platform === 'win32' ? join(home, 'AppData', 'Roaming', 'Zed') : join(home, '.config', 'zed');
    mkdirSync(zedDir, { recursive: true });
    mkdirSync(join(home, '.gemini'), { recursive: true });
    writeFileSync(join(zedDir, 'settings.json'), '// Zed 설정\n{\n  "theme": "One Dark", // 주석\n  "vim_mode": true,\n}\n');
    writeFileSync(join(home, '.gemini', 'settings.json'), '{ 이건 JSON 이 아님');
    mkdirSync(join(home, '.cursor'), { recursive: true });
    writeFileSync(join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { kordoc: { command: 'node', args: [kordocMcpPath()] }, other: { command: 'x' } } }));
    mkdirSync(join(home, '.codex'), { recursive: true });
    writeFileSync(join(home, '.codex', 'config.toml'), 'model = "o4"\n\n[mcp_servers.kordoc-ai]\ncommand = "old"\n\n[mcp_servers.kordoc-ai.env]\nA = "1"\n\n[mcp_servers.other]\ncommand = "keep"\n');
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA };
    Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming') });
    try {
      const before = await call('detect_mcp_env');
      expect(before.clients.find((c: { id: string }) => c.id === 'cursor')).toMatchObject({ configured: false });
      const r = await call('install_mcp_config', { clients: ['cursor', 'zed', 'gemini-cli', 'codex', 'nope'], root_dir: env.work });
      expect(r.installed.sort()).toEqual(['codex', 'cursor', 'zed']);
      expect(r.failed.map((f: { client: string }) => f.client).sort()).toEqual(['gemini-cli', 'nope']);
      const servers = JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf-8')).mcpServers;
      expect(Object.keys(servers).sort()).toEqual(['kordoc-ai', 'other']); // 예전 판이 등록한 kordoc 은 지움
      const cursor = servers['kordoc-ai'];
      expect(cursor.command).toBe(process.execPath);
      expect(cursor.args[0]).toMatch(/dist[\\/]bundle\.mjs$/);
      expect(cursor.args[1]).toBe('--mcp');
      expect(existsSync(cursor.args[0])).toBe(true);
      expect(cursor.env.KORDOC_ROOT).toBe(env.work);
      expect(JSON.stringify(cursor)).not.toContain('npx');
      const zed = JSON.parse(readFileSync(join(zedDir, 'settings.json'), 'utf-8'));
      expect(zed.theme).toBe('One Dark');
      expect(zed.context_servers['kordoc-ai'].command.path).toBe(process.execPath);
      const toml = readFileSync(join(home, '.codex', 'config.toml'), 'utf-8');
      expect(toml).toContain('model = "o4"');
      expect(toml).toContain('[mcp_servers.other]\ncommand = "keep"');
      expect(toml).not.toMatch(/command = "old"/);
      // 사용자가 env 하위 표에 넣은 열쇠는 둔다 (51차)
      expect(toml).toContain('A = "1"');
      expect(toml.match(/^\[mcp_servers\.kordoc-ai\]$/gm)).toHaveLength(1);
      expect(toml).toContain(`args = [${JSON.stringify(cursor.args[0])}, "--mcp"]`);
      expect(toml).toContain(`KORDOC_ROOT = ${JSON.stringify(env.work)}`);
      expect(existsSync(join(zedDir, 'settings.json.kordoc-backup'))).toBe(true);
      expect(readFileSync(join(home, '.gemini', 'settings.json'), 'utf-8')).toBe('{ 이건 JSON 이 아님');
      const after = await call('detect_mcp_env');
      expect(after.clients.find((c: { id: string }) => c.id === 'cursor')).toMatchObject({ configured: true });
      expect(after.clients.find((c: { id: string }) => c.id === 'codex')).toMatchObject({ configured: true });
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('주석 설정 값 속 쉼표는 그대로, 다시 연결하면 직전 판도 백업, 옛 자리를 가리키는 등록은 "다시 연결 필요", Windows 스토어판 Claude Desktop 자리', async () => {
    const home = join(env.base, 'home2');
    const zedDir = process.platform === 'win32' ? join(home, 'AppData', 'Roaming', 'Zed') : join(home, '.config', 'zed');
    mkdirSync(zedDir, { recursive: true });
    writeFileSync(join(zedDir, 'settings.json'), '// 주석\n{\n  "default_prompt": "short, }",\n  "vim_mode": true,\n}\n');
    mkdirSync(join(home, '.cursor'), { recursive: true });
    writeFileSync(join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { 'kordoc-ai': { command: join(home, 'gone', 'node.exe'), args: ['x'] } } }));
    mkdirSync(join(home, '.codex'), { recursive: true });
    writeFileSync(join(home, '.codex', 'config.toml'), `model = "o4"\n\n[mcp_servers.kordoc-ai]\ncommand = ${JSON.stringify(join(home, 'gone', 'node.exe'))}\nargs = ["x"]\n`);
    const local = join(home, 'AppData', 'Local');
    mkdirSync(join(local, 'Claude-Data', 'claude_abc123'), { recursive: true });
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA, CODEX_HOME: process.env.CODEX_HOME };
    delete process.env.CODEX_HOME;
    Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: local });
    try {
      const before = await call('detect_mcp_env');
      expect(before.clients.find((c: { id: string }) => c.id === 'cursor')).toMatchObject({ configured: false, stale: true });
      expect(before.clients.find((c: { id: string }) => c.id === 'codex')).toMatchObject({ configured: false, stale: true });
      if (process.platform === 'win32') {
        expect(before.clients.find((c: { id: string }) => c.id === 'claude-desktop').config_path).toBe(join(local, 'Claude-Data', 'claude_abc123', 'claude_desktop_config.json'));
      }
      await call('install_mcp_config', { clients: ['zed', 'cursor', 'codex'] });
      expect(JSON.parse(readFileSync(join(zedDir, 'settings.json'), 'utf-8')).default_prompt).toBe('short, }');
      await call('install_mcp_config', { clients: ['zed'] });
      expect(existsSync(join(zedDir, 'settings.json.kordoc-backup'))).toBe(true);
      expect(existsSync(join(zedDir, 'settings.json.kordoc-backup-last'))).toBe(true);
      expect(existsSync(join(home, '.cursor', 'mcp.json.kordoc-backup'))).toBe(true);
      const after = (await call('detect_mcp_env')).clients;
      expect(after.find((c: { id: string }) => c.id === 'cursor')).toMatchObject({ configured: true });
      expect(after.find((c: { id: string }) => c.id === 'codex')).toMatchObject({ configured: true });
      expect(readFileSync(join(home, '.codex', 'config.toml'), 'utf-8')).toContain('model = "o4"');
      // 설정 파일이 심볼릭 링크(dotfiles 저장소)면 링크는 그대로 두고 대상 파일에 쓴다
      if (process.platform !== 'win32') {
        const { lstatSync, renameSync, symlinkSync } = await import('node:fs');
        const real = join(home, 'dotfiles-cursor.json');
        renameSync(join(home, '.cursor', 'mcp.json'), real);
        symlinkSync(real, join(home, '.cursor', 'mcp.json'));
        await call('install_mcp_config', { clients: ['cursor'] });
        expect(lstatSync(join(home, '.cursor', 'mcp.json')).isSymbolicLink()).toBe(true);
        expect(JSON.parse(readFileSync(real, 'utf-8')).mcpServers['kordoc-ai']).toBeTruthy();
      }
      // 제거 때(엔진 --mcp-remove): 이 설치를 가리키는 등록만 지우고, 다른 자리를 가리키는 등록·다른 서버·다른 설정은 둔다
      writeFileSync(join(zedDir, 'settings.json'), JSON.stringify({ vim_mode: true, context_servers: { 'kordoc-ai': { command: { path: join(home, 'dev', 'node'), args: ['x'] } } } }));
      const removed = await removeMcpConfig();
      expect(removed).toEqual(expect.arrayContaining(['Cursor', 'Codex']));
      expect(removed).not.toContain('Zed');
      expect(JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf-8')).mcpServers['kordoc-ai']).toBeUndefined();
      const toml = readFileSync(join(home, '.codex', 'config.toml'), 'utf-8');
      expect(toml).toContain('model = "o4"');
      expect(toml).not.toContain('kordoc-ai');
      expect(JSON.parse(readFileSync(join(zedDir, 'settings.json'), 'utf-8')).context_servers['kordoc-ai']).toBeTruthy();
      expect((await call('detect_mcp_env')).clients.find((c: { id: string }) => c.id === 'cursor')).toMatchObject({ configured: false });
      // CODEX_HOME 이 있으면 Codex 가 읽는 그 폴더의 config.toml 에 쓴다
      process.env.CODEX_HOME = join(home, 'codex-home');
      expect((await call('detect_mcp_env')).clients.find((c: { id: string }) => c.id === 'codex').config_path).toBe(join(home, 'codex-home', 'config.toml'));
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe('watch_start·watch_stop·watch_list', () => {
  it('새 문서가 들어오면 변환하고 watch_event 알림', async () => {
    const dir = join(env.base, 'inbox');
    const out = join(env.base, 'inbox-out');
    mkdirSync(join(dir, 'sub'), { recursive: true });
    const { id } = await call('watch_start', { dir, out_dir: out, format: 'md' });
    try {
      expect((await call('watch_list')).map((w: { id: string }) => w.id)).toContain(id);
      await expect(call('watch_start', { dir })).rejects.toThrow(/이미 지켜보는/);
      // 안쪽 폴더를 또 걸면 그 안 문서가 두 번 변환된다
      await expect(call('watch_start', { dir: join(dir, 'sub') })).rejects.toThrow(/안팎으로 겹칩니다/);
      copyFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx'), join(dir, 'sub', '공문.hwpx'));
      writeFileSync(join(dir, '메모.txt'), '무시되는 글자 파일');
      const mock = vi.mocked(sendNotification);
      const deadline = Date.now() + 40_000; // 보통 2초, 전체 테스트 병렬 실행(Chromium·OCR)으로 CPU 가 바쁘면 15초를 넘는다
      while (!mock.mock.calls.some(([m]) => m === 'watch_event') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
      const event = mock.mock.calls.find(([m]) => m === 'watch_event')?.[1] as { id: string; ok: boolean; output_path: string };
      expect(event).toMatchObject({ id, ok: true });
      expect(event.output_path).toBe(join(out, 'sub', '공문_hwpx.md'));
      expect(readFileSync(event.output_path, 'utf-8')).toContain('체육대회');
      expect((await call('watch_list')).find((w: { id: string }) => w.id === id).processed).toBe(1);
    } finally {
      expect(await call('watch_stop', { id })).toBe(true);
    }
    expect(await call('watch_stop', { id })).toBe(false);
  }, 60_000);

  it('같은 이름 다른 확장자는 결과가 겹치지 않는다 (공문_hwpx.md · 공문_pdf.md)', async () => {
    const { resultName } = await import('../src/core/watch/index.js');
    expect(resultName(join('a', '공문.hwpx'), 'md')).toBe('공문_hwpx.md');
    expect(resultName(join('a', '공문.PDF'), 'txt')).toBe('공문_pdf.txt');
  });

  it('결과 폴더가 지켜볼 폴더와 같거나 위면 시작할 때 거절하고 할 일 안내', async () => {
    const dir = join(env.base, 'watch-parent', '받은 문서');
    mkdirSync(dir, { recursive: true });
    await expect(call('watch_start', { dir, out_dir: join(env.base, 'watch-parent') })).rejects.toThrow(/결과 폴더를 지켜볼 폴더 안이나 전혀 다른 폴더로 바꾸세요/);
    await expect(call('watch_start', { dir, out_dir: dir })).rejects.toThrow(/바깥\(위\) 폴더/);
    expect((await call('watch_list')).some((w: { dir: string }) => w.dir === dir)).toBe(false);
  });

  // 맥은 끌어 놓은 경로가 자소 분리(NFD), Windows 는 대소문자를 가리지 않는다: 같은 폴더를 다른 글자열로 두 번 걸면 두 감시가 같은 결과 파일에 쓴다
  const variant = (d: string) => (process.platform === 'darwin' ? d.normalize('NFD') : process.platform === 'win32' ? d.toUpperCase() : null);
  it.skipIf(!variant('가'))('같은 폴더를 자소 분리·대소문자만 다른 경로로 또 걸면 거절', async () => {
    const dir = join(env.base, '감시 폴더 Inbox');
    mkdirSync(dir, { recursive: true });
    const { id } = await call('watch_start', { dir, out_dir: join(env.base, '감시 결과') });
    try {
      await expect(call('watch_start', { dir: variant(dir)!, out_dir: join(env.base, '감시 결과 2') })).rejects.toThrow(/이미 지켜보는/);
    } finally {
      await call('watch_stop', { id });
    }
  });
});

describe('ocr (리드 구현) — 계약 모양으로 등록', () => {
  it.skipIf(!ocrModelsReady())('이미지 글자 읽기 (내장 OCR)', async () => {
    const img = join(env.work, '글자.png');
    writeFileSync(img, await makePng(640, 160, 'KORDOC 2026'));
    const r = await call('ocr', { input_path: img, engine: 'local' });
    expect(r).toMatchObject({ success: true, engine: 'local' });
    expect(r.markdown).toMatch(/KORDOC|2026/);
    expect(existsSync(r.output_path)).toBe(true);
  }, 60_000);
});

describe('메서드 목록', () => {
  it('v2 문서·시스템 메서드 등록, v1 이름(diff·extract_tables·install_node·form_extract*) 없음', async () => {
    const { RpcRouter } = await import('../src/rpc/router.js');
    const { registerAllMethods } = await import('../src/rpc/methods/index.js');
    const router = new RpcRouter();
    registerAllMethods(router);
    const names = router.listMethods();
    for (const m of ['reveal_file', 'scan_paths', 'models_status', 'models_import', 'doc_info', 'convert', 'convert_batch', 'render_pages', 'export_pdf', 'ocr',
      'compare', 'tables_extract', 'gongmun_meta', 'generate_hwpx', 'template_fields', 'template_fill', 'mail_merge', 'lint', 'redact', 'redact_batch', 'seal',
      'patch_document', 'validate_hwpx', 'watch_start', 'watch_stop', 'watch_list', 'to_hwpx', 'to_hwpx_batch', 'compare_hwpx', 'bundle_pdf', 'pdf_stamp',
      'extract_images', 'search_files', 'collect_fields', 'collect_run', 'write_file', 'read_file_b64', 'template_library', 'template_add', 'template_remove',
      'template_analyze', 'template_starter', 'org_autofill', 'form_schema', 'form_fill', 'render_preview', 'edit_open']) {
      expect(names).toContain(m);
    }
    for (const m of ['diff', 'extract_tables', 'install_node', 'form_extract', 'form_extract_candidates', 'form_extract_batch']) expect(names).not.toContain(m);
  });

  it('파일 시스템 오류는 할 일까지 적은 한국어', async () => {
    await expect(call('list_files', { path: join(env.base, '없는폴더') })).rejects.toThrow(/찾을 수 없습니다.*확인하세요/);
  });
});

describe('앱 판 정본', () => {
  it('엔진의 APP_VERSION 은 tauri.conf.json·루트 package.json 판과 같다 (빠뜨리면 설정 화면·MCP 서버가 옛 판을 알린다)', () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const tauri = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf-8')) as { version: string };
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as { version: string };
    expect(APP_VERSION).toBe(tauri.version);
    expect(APP_VERSION).toBe(pkg.version);
  });
});
