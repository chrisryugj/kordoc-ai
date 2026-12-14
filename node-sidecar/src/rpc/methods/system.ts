/** RPC 메서드 — 시스템·설정·파일 열기·목록 펼치기·MCP·모델·배치 매니페스트 */

import { execFile } from 'node:child_process';
import { readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { RpcRouter } from '../router.js';
import { getSettings, updateSettings, maskSecrets } from '../../infra/config.js';
import { syncOfflineEnv } from '../../infra/net-guard.js';
import { unloadEmbedded } from '../../infra/llm/embedded.js';
import { logger } from '../../infra/logger.js';
import { detectMcpEnv, installMcpConfig } from '../../core/mcp-setup/index.js';
import { modelsImport, modelsStatus, selftest, systemInfo } from '../../core/system/index.js';
import { downloadHandwritingModel } from '../../core/ai/models.js';
import { scanPaths } from '../../core/files/index.js';
import { optPath, registrar, reqPath, reqPaths, strList } from './params.js';
import { winTool } from '../../infra/win-tools.js';

/** 탐색기·Finder·기본 앱 실행 — 윈도 explorer 는 성공해도 종료 코드 1 을 자주 내므로 결과를 따지지 않는다 */
function launch(cmd: string, args: string[], verbatim = false): Promise<boolean> {
  // 화면 시험·시연 녹화: 사용자 화면에 한글·탐색기 창을 띄우지 않는다 (실측: 녹화 중 AI 가 open_result 를 불러 사용자의 한글에 결과가 열림)
  if (process.env.KORDOC_AI_NO_LAUNCH === '1') {
    logger.info(`[open] KORDOC_AI_NO_LAUNCH: ${cmd} 를 띄우지 않음`);
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: false, windowsVerbatimArguments: verbatim }, (err) => {
      const code = (err as { code?: unknown } | null)?.code;
      if (err && !(process.platform === 'win32' && code === 1)) logger.warn(`[open] ${cmd} 실패: ${err.message}`);
      resolve(true);
    });
  });
}

const winPath = (p: string) => p.replace(/\//g, '\\');
/** explorer 인자 — explorer 는 쉼표를 인자 구분으로 읽어 `/select,C:\a,b.pdf` 가 `C:\a` 에서 잘린다. 경로를 큰따옴표로 감싸
 *  그대로(windowsVerbatimArguments) 넘긴다: Node 가 다시 감싸면 안쪽 따옴표가 \" 로 바뀌어 explorer 가 못 읽는다. 윈도 경로에는 " 가 들어갈 수 없다 */
export function explorerArgs(path: string, select = false): string[] {
  const quoted = `"${winPath(path)}"`;
  return [select ? `/select,${quoted}` : quoted];
}
const opener = () => (process.platform === 'darwin' ? 'open' : 'xdg-open');

/** 기본 앱으로 열어도 되는 확장자 (실행 파일 차단) */
const OPENABLE_EXT = new Set(['.hwp', '.hwpx', '.hml', '.hwpml', '.pdf', '.xls', '.xlsx', '.docx', '.pptx', '.txt', '.md', '.csv', '.html', '.json', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.tif', '.tiff']);

export function registerSystem(router: RpcRouter): void {
  const reg = registrar(router);

  reg('ping', () => 'pong');
  reg('system_info', () => systemInfo());
  reg('engine_selftest', (p) => selftest({ ocr: p.ocr as boolean | undefined, llama: p.llama as boolean | undefined }));

  // 설정 — API 키는 가려서 보낸다. 바뀌면 폐쇄망 env·내장 모델 상태를 맞춘다
  reg('get_settings', () => maskSecrets(getSettings()));
  reg('update_settings', async (p) => {
    const patch = p.settings as Record<string, unknown> | undefined;
    if (!patch) throw new Error('바꿀 설정이 없습니다.');
    const prev = getSettings().ai.embedded;
    // 화면의 저장이다: 값을 넣어 저장했거나 안내를 닫았으면 깨진 설정 파일 표지를 지운다(내부 저장은 남긴다)
    const next = await updateSettings(patch, { byUser: true, dismissBroken: p.dismiss_broken === true });
    syncOfflineEnv();
    if (JSON.stringify(prev) !== JSON.stringify(next.ai.embedded)) await unloadEmbedded();
    return maskSecrets(next);
  });

  reg('open_folder', async (p) => {
    const dir = reqPath(p.path);
    if (!(await stat(dir)).isDirectory()) throw new Error('폴더가 아닙니다. 폴더를 고르세요.');
    if (process.platform === 'win32') return launch(winTool('explorer'), explorerArgs(dir), true);
    return launch(opener(), [dir]);
  });

  reg('open_file', async (p) => {
    const file = reqPath(p.path);
    if (!(await stat(file)).isFile()) throw new Error('파일이 아닙니다. 파일을 고르세요.');
    // 링크는 실제 경로로 풀어 그 형식을 본다: 맥에서 "보고.pdf" 이름의 링크가 실행 파일을 가리키면 open 이 터미널로 실행했다
    const real = await realpath(file);
    const extOf = (p: string) => p.toLowerCase().match(/\.[^.\\/]+$/)?.[0] ?? '';
    const ext = extOf(file);
    if (!OPENABLE_EXT.has(ext)) throw new Error(`이 형식은 앱에서 열 수 없습니다: ${ext || '확장자 없음'}`);
    if (!OPENABLE_EXT.has(extOf(real))) throw new Error(`이 파일은 다른 형식의 파일을 가리키는 링크라 열지 않았습니다: ${basename(file)}`);
    if (process.platform === 'win32') return launch(winTool('explorer'), explorerArgs(file), true);
    return launch(opener(), [file]);
  });

  // 탐색기·Finder 에서 파일을 고른 채로 폴더 열기
  reg('reveal_file', async (p) => {
    const file = reqPath(p.path);
    await stat(file);
    if (process.platform === 'win32') return launch(winTool('explorer'), explorerArgs(file, true), true);
    if (process.platform === 'darwin') return launch('open', ['-R', file]);
    return launch('xdg-open', [dirname(file)]);
  });

  reg('list_files', async (p) => {
    const dir = reqPath(p.path);
    const entries = await readdir(dir);
    return Promise.all(entries.map(async (name) => {
      const s = await stat(join(dir, name)).catch(() => null);
      return { name, is_dir: !!s?.isDirectory(), size: s?.size ?? 0 };
    }));
  });

  reg('scan_paths', (p) => scanPaths(reqPaths(p.paths), undefined, p.pictures === true));

  reg('detect_mcp_env', () => detectMcpEnv());
  reg('install_mcp_config', (p) => {
    const clients = strList(p.clients);
    if (!clients?.length) throw new Error('등록할 프로그램을 하나 이상 고르세요.');
    return installMcpConfig(clients, optPath(p.root_dir), { allowWider: p.allow_wider === true });
  });

  reg('models_status', () => modelsStatus());
  reg('models_import', (p) => modelsImport(reqPath(p.dir)));
  reg('models_handwriting_download', async (_p, signal) => ({ path: await downloadHandwritingModel(signal) }));

  // kordoc-launcher(우클릭 메뉴)가 남긴 %TEMP%/kordoc-batch-*.json — 임시 폴더 + 파일 이름 패턴만
  reg('read_batch_manifest', async (p) => {
    const path = reqPath(p.path);
    const name = basename(path);
    // 화면이 "넘겨받은 파일 목록을 읽지 못했습니다: " 뒤에 붙인다: 영어(파싱 원문 등) 없이 할 일까지 한 문장으로
    const again = '파일을 다시 고른 뒤 우클릭 메뉴를 누르세요.';
    if (!/^kordoc-batch-\d+\.json$/.test(name)) throw new Error(`허용되지 않은 파일 목록 이름이라 열지 않았습니다. ${again}`);
    const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    // 앱(Rust)은 임시 폴더를 TMP 먼저, Node 의 tmpdir() 은 TEMP 먼저 본다 — 관리자가 TEMP 만 옮긴 PC 에서 둘이 달라 여러 파일 동작이 늘 실패했다
    const temps = [tmpdir(), process.env.TMP, process.env.TEMP].filter((d): d is string => !!d).map(norm);
    if (!temps.some((d) => norm(path).startsWith(`${d}/`))) throw new Error(`파일 목록은 임시 폴더에 있는 것만 읽습니다. ${again}`);
    if ((await stat(path)).size > 1024 * 1024) throw new Error('파일 목록이 너무 큽니다(1MB까지). 파일을 몇 번에 나눠 고른 뒤 우클릭 메뉴를 다시 누르세요.');
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(path, 'utf8'));
    } catch {
      throw new Error(`파일 목록이 깨져 읽을 수 없습니다. ${again}`);
    }
    const obj = parsed as { action?: unknown; files?: unknown; created_at?: unknown };
    if (!obj || typeof obj.action !== 'string' || !Array.isArray(obj.files)) throw new Error(`파일 목록에 할 일과 파일이 적혀 있지 않습니다. ${again}`);
    // 지난 목록은 치운다 (안 치우면 우클릭할 때마다 임시 폴더에 고른 파일 경로 목록이 쌓여 남는다).
    // 방금 읽은 것은 두지만(엔진이 죽었다 켜지면 화면이 한 번 더 읽는다) 다음 우클릭 때 치워진다
    // 앱(Rust)이 쓰는 TMP 도 본다: TEMP 만 보면 둘이 다른 PC 에서 목록이 안 치워졌다
    const old = Date.now() - 10 * 60_000;
    for (const dir of new Set([tmpdir(), process.env.TMP, process.env.TEMP].filter((d): d is string => !!d))) {
      for (const f of await readdir(dir).catch(() => [] as string[])) {
        if (!/^kordoc-batch-\d+\.json$/.test(f) || f === name) continue;
        const p2 = join(dir, f);
        if (((await stat(p2).catch(() => null))?.mtimeMs ?? Infinity) < old) await rm(p2, { force: true }).catch(() => undefined);
      }
    }
    return {
      action: obj.action,
      files: obj.files.filter((f): f is string => typeof f === 'string'),
      created_at: typeof obj.created_at === 'string' ? obj.created_at : undefined,
    };
  });
}
