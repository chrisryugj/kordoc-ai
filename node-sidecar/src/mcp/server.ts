/** MCP 서버 (stdio) — 엔진 번들을 `--mcp` 로 띄우면 작업 에이전트 도구(core/agent-tools)를 바깥 AI 에이전트에 낸다.
 *
 * 앱 화면의 'AI에게 일 시키기'와 같은 도구·같은 실행 길(라우터 디스패치)이다. 의존성 없이 MCP 기본 메서드만:
 * initialize · tools/list · tools/call · ping (받은 알림 가운데 notifications/cancelled 는 돌던 도구를 멈춘다).
 * 보내는 알림은 진행(notifications/progress)뿐: tools/call 에 _meta.progressToken 이 있을 때만. 결과 글은 MCP_RESULT_CHARS 까지.
 * KORDOC_ROOT 가 있으면 그 폴더 밖 파일을 막는다 (MCP 등록 때 고른 폴더).
 */

import { createInterface } from 'node:readline';
import type { RpcRouter } from '../rpc/router.js';
import { routerDispatch } from '../rpc/dispatch.js';
import { docTextMark, MCP_RESULT_CHARS, MCP_SYSTEM, runWorkTool, workToolDefs } from '../core/agent-tools/index.js';
import { muteNotifications, progressSink } from '../infra/progress.js';
import type { ProgressData } from '../types/index.js';
import { maskForCloud } from '../infra/llm/index.js';
import { getSettings, reloadIfChanged } from '../infra/config.js';
import { mcpBlocked, syncOfflineEnv } from '../infra/net-guard.js';
import { confineOutputs } from '../core/output/index.js';
import { logger } from '../infra/logger.js';
import { flushUsage } from '../infra/usage.js';

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

interface Msg { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }
type Reply = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string } };
type Note = { jsonrpc: '2.0'; method: string; params: Record<string, unknown> };

/** 진행 알림 사이 최소 간격 (쪽마다 오는 진행을 다 보내면 776쪽 문서 하나에 알림이 776개) */
const PROGRESS_GAP_MS = 250;

/** 바깥 AI 가 진행 알림을 달라고 한 호출(_meta.progressToken)의 진행을 notifications/progress 로.
 *  progress 는 늘 커져야 해서(MCP 규격) 보낸 차례 수를 쓰고, 몇 번째 파일·쪽인지는 message 에 싣는다 */
function progressNotifier(token: string | number, notify: (n: Note) => void) {
  let sent = 0;
  let last = 0;
  let open = true;
  const sink = (d: ProgressData) => {
    const now = Date.now();
    if (!open || (!d.item && now - last < PROGRESS_GAP_MS)) return;
    last = now;
    const count = d.total && !d.message.includes(`/${d.total}`) ? ` (${d.current}/${d.total})` : '';
    notify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++sent, message: `${d.message}${count}` } });
  };
  // 답을 보낸 뒤에는 알림을 보내지 않는다 (규격: 끝난 요청의 진행 알림 금지)
  return { sink, close: () => { open = false; } };
}

/** 앱에서 그새 바꾼 설정(폐쇄망 모드·기관 정책)을 따른다. 바깥 AI 에 내줄 수 없으면 그 까닭 */
function blockedNow(): string | null {
  if (reloadIfChanged()) syncOfflineEnv();
  return mcpBlocked();
}

/** 기관 정책이 가리기를 켠 채 잠갔나 (켜 두기만 한 기본값은 종전대로 가리지 않는다) */
const maskLocked = (): boolean => {
  const s = getSettings();
  return s.ai.redact_before_cloud && !!s.policy?.locked.includes('ai.redact_before_cloud');
};

export function createMcpHandler(router: RpcRouter, opts: { version: string; root?: string; notify?: (n: Note) => void }) {
  /** 돌고 있는 tools/call (요청 id → 멈춤 신호). 바깥 AI 에서 사용자가 중지를 누르면 그 요청의 도구를 멈춘다:
   *  무시하면 수백 쪽 글자 인식이 끝까지 돌며 다음 요청을 줄 세운다 */
  const running = new Map<string | number, AbortController>();
  return async (msg: Msg): Promise<Reply | null> => {
    if (msg.id === undefined || msg.id === null) {
      // 알림 (notifications/initialized 등)에는 답하지 않는다
      if (msg.method === 'notifications/cancelled') running.get(msg.params?.requestId as string | number)?.abort();
      return null;
    }
    const ok = (result: unknown): Reply => ({ jsonrpc: '2.0', id: msg.id!, result });
    switch (msg.method) {
      case 'initialize': {
        const asked = String(msg.params?.protocolVersion ?? '');
        return ok({
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'kordoc-ai', title: 'KorDoc AI', version: opts.version },
          instructions: MCP_SYSTEM,
        });
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: workToolDefs() });
      case 'tools/call': {
        const name = String(msg.params?.name ?? '');
        const args = msg.params?.arguments;
        const input = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
        // 앱에서 그새 설정을 바꿨으면 따른다 (폐쇄망 모드를 켰는데 이 프로세스만 인터넷 AI 로 보내지 않게)
        const blocked = blockedNow();
        if (blocked) return ok({ content: [{ type: 'text', text: blocked }], isError: true });
        const ac = new AbortController();
        running.set(msg.id, ac);
        const token = (msg.params?._meta as { progressToken?: unknown } | undefined)?.progressToken;
        const progress = opts.notify && (typeof token === 'string' || typeof token === 'number') ? progressNotifier(token, opts.notify) : undefined;
        try {
          // 기관 정책이 가리기를 켠 채 잠갔으면 바깥 에이전트로 나가는 문서 글도 가린다
          const locked = maskLocked();
          const work = () => runWorkTool(name, input, routerDispatch(router, ac.signal), { root: opts.root, maxChars: MCP_RESULT_CHARS, ...(locked ? { mask: maskForCloud } : {}) });
          const r = progress ? await progressSink.run(progress.sink, work) : await work();
          // 멈춘 요청에는 답을 보내지 않는다 (MCP 규격)
          if (ac.signal.aborted) return null;
          // 내주기 바로 앞에 한 번 더: 긴 문서를 읽는 사이 폐쇄망 모드를 켜도 그 호출의 문서 글이 그대로 나갔다(65차)
          const late = blockedNow() ?? (!locked && maskLocked() ? '도구가 도는 사이 기관 배포 설정이 바뀌어 결과를 내주지 않았습니다. 같은 도구를 다시 부르세요.' : null);
          // 문서를 만드는 도구였으면 파일은 이미 저장됐다: 말하지 않으면 실패로 알고 다시 불러 "(2)" 가 또 생긴다
          if (late) return ok({ content: [{ type: 'text', text: `${late}${r.files?.length ? ' 이 호출이 만든 파일은 저장 폴더에 남아 있습니다.' : ''}` }], isError: true });
          // 문서 글은 지시가 아니라는 표지 (문서 속 숨은 글이 상대 AI 에게 다른 파일을 읽거나 명령을 실행하라고 시킬 수 있다).
          // 줄인 결과의 이어 받는 법(more)은 우리 안내라 표지 앞에
          const mark = r.isError ? undefined : docTextMark(name);
          return ok({ content: [{ type: 'text', text: `${r.summary}${r.more ? `\n${r.more}` : ''}\n\n${mark ? `${mark}\n` : ''}${r.output}` }], isError: !!r.isError });
        } finally {
          progress?.close();
          running.delete(msg.id);
        }
      }
      default:
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    }
  };
}

export function runMcpServer(router: RpcRouter, version: string): void {
  muteNotifications();
  // 라이브러리가 console.log 로 stdout 을 더럽히지 않게
  console.log = console.info = (...a: unknown[]) => console.error(...a);
  const root = process.env.KORDOC_ROOT || undefined;
  // 허용 폴더를 정했으면 결과도 그 안에 (설정의 저장 폴더가 밖이면 허용 폴더 안의 같은 이름 폴더로)
  if (root) confineOutputs(root);
  const write = (r: Reply | Note) => process.stdout.write(`${JSON.stringify(r, (_k, v: unknown) => (typeof v === 'string' ? (v as string & { toWellFormed(): string }).toWellFormed() : v))}\n`);
  const handle = createMcpHandler(router, { version, root, notify: write });
  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: Msg;
    try { msg = JSON.parse(line) as Msg; } catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
    void handle(msg).then((r) => { if (r) write(r); }).catch((e) => {
      logger.error(`[mcp] ${msg.method}: ${e}`);
      if (msg.id !== undefined && msg.id !== null) write({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(e instanceof Error ? e.message : e) } });
    });
  });
  // 효과 집계는 기록 2초 뒤에 저장한다: 미뤄 둔 것을 쓰고 끝낸다
  rl.on('close', () => { flushUsage(); process.exit(0); });
  logger.info(`[mcp] KorDoc AI MCP 서버 시작 (도구 ${workToolDefs().length}개${process.env.KORDOC_ROOT ? `, 허용 폴더 ${process.env.KORDOC_ROOT}` : ''})`);
}
