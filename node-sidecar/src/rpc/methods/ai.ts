/** RPC 메서드 — AI (계약: types/rpc-contract.ts 의 "AI" 영역) */

import type { RpcRouter } from '../router.js';
import type { ChatMessage, GenerateParams, RpcParams } from '../../types/rpc-contract.js';
import { validatePath } from '../../infra/pathGuard.js';
import { toAiError } from '../../core/errors.js';
import { registrar } from './params.js';
import { summarize } from '../../core/summary/index.js';
import { reviewDocument } from '../../core/inspect/index.js';
import { chatWithDocs } from '../../core/ai/chat.js';
import { draftDocument } from '../../core/ai/draft.js';
import { rewriteText, type RewriteMode } from '../../core/ai/rewrite.js';
import { suggestFill } from '../../core/ai/fill.js';
import { writeFromTemplate } from '../../core/ai/template-write.js';
import { agentStep, type AgentEvent, type AgentToolDef } from '../../core/ai/agent-step.js';
import { extractTable } from '../../core/ai/extract.js';
import { fitLinesWithAi } from '../../core/ai/fit-lines.js';
import { fitPagesWithAi } from '../../core/ai/fit-pages.js';
import { aiStatus, aiTest, aiWarmup, listServerModels } from '../../core/ai/status.js';
import { primeHost } from '../../infra/llm/index.js';
import { localServers, subscriptionModels, subscriptionStatus, subscriptionUpdate } from '../../core/ai/connect.js';
import { CATALOG, catalog, deleteModel, downloadModel, importModel, listModels, runningDownloads, stopDownload } from '../../core/ai/models.js';

const paths = (v: unknown, what: string): string[] => {
  if (!Array.isArray(v) || !v.length) throw new Error(`${what}를 하나 이상 고르세요.`);
  return v.map((p) => validatePath(String(p)));
};
const optPaths = (v: unknown): string[] => (Array.isArray(v) ? v.map((p) => validatePath(String(p))) : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function registerAi(router: RpcRouter): void {
  // AI 공급자·네트워크 오류를 할 일을 적은 한국어로 (registrar 와 같은 자리에서)
  const reg: RpcRouter['register'] = (name, handler, opts) => router.register(name, async (p, signal) => {
    try { return await handler(p, signal); } catch (err) { throw toAiError(err); }
  }, opts);
  // ── 연결 ──
  // 상태를 보기 전에 AI 서버 이름을 실제 주소로 풀어 둔다. 안 풀면 점이 든 내부 이름(ai.gaon.go.kr)이 폐쇄망 모드에서
  // 앱을 켤 때마다 "외부 AI"로 판정돼 AI 기능이 잠기고, 잠겨 있어서 이름을 풀어 줄 첫 요청도 나가지 않는다
  reg('ai_status', async () => { await primeHost().catch(() => undefined); return aiStatus(); });
  reg('ai_test', (_p, signal) => aiTest(signal), { heavy: true });
  reg('ai_list_models', (p, signal) => listServerModels({ base_url: str(p.base_url), api_key: str(p.api_key), slot: p.slot === 'local' || p.slot === 'anthropic' || p.slot === 'gemini' ? p.slot : 'openai' }, signal));
  reg('ai_local_servers', (_p, signal) => localServers(signal));
  reg('ai_subscription_status', (p, signal) => subscriptionStatus(p, signal));
  reg('ai_subscription_models', (p, signal) => subscriptionModels(p, signal));
  reg('ai_subscription_update', (p, signal) => subscriptionUpdate(p, signal));
  reg('ai_warmup', () => aiWarmup(), { heavy: true });

  // ── 내장 모델 ──
  // 받기·가져오기·지우기 오류는 AI 오류 표를 거치지 않는다: 그 표는 연결 끊김을 "기관 AI 서버나 Ollama…", 시간 초과를 "더 짧은 문서로…"로
  // 바꿨다. 네트워크 오류는 models.ts(downloadFailure)가, 파일 오류는 toUserError 가 한국어로 바꾼다
  const model = registrar(router);
  model('llm_catalog', () => catalog());
  model('llm_list', () => listModels());
  model('llm_download', async (p, signal) => {
    const item = CATALOG.find((c) => c.id === p.id);
    if (!item) throw new Error(`추천 목록에 없는 모델입니다: ${String(p.id)}`);
    return { path: await downloadModel(item, signal) };
  });
  model('llm_downloads', () => runningDownloads());
  model('llm_download_stop', (p) => stopDownload(String(p.id ?? '')));
  model('llm_import', async (p, signal) => ({ path: await importModel(validatePath(String(p.path ?? '')), signal) }));
  model('llm_delete', (p) => deleteModel(validatePath(String(p.path ?? ''))));

  // ── 문서 AI ──
  reg('ai_summarize', (p, signal) => {
    const q = p as RpcParams<'ai_summarize'>;
    return summarize({ text: str(q.text), path: q.path ? validatePath(q.path) : undefined, style: q.style, length: q.length }, signal);
  }, { heavy: true });

  reg('ai_chat', (p, signal) => chatWithDocs({
    paths: paths(p.paths, '대화할 문서'),
    question: String(p.question ?? ''),
    history: Array.isArray(p.history) ? (p.history as ChatMessage[]) : [],
  }, signal), { heavy: true });

  reg('ai_draft', (p, signal) => {
    const q = p as RpcParams<'ai_draft'>;
    return draftDocument({ instruction: String(q.instruction ?? ''), preset: str(q.preset), kind: q.kind, references: optPaths(q.references), length: q.length, pages: typeof q.pages === 'number' ? q.pages : undefined, org: q.org !== false }, signal);
  }, { heavy: true });

  reg('ai_rewrite', (p, signal) => rewriteText({
    text: String(p.text ?? ''),
    mode: String(p.mode ?? 'polish') as RewriteMode,
    instruction: str(p.instruction),
  }, signal), { heavy: true });

  reg('ai_review', (p, signal) => reviewDocument({ path: validatePath(String(p.path ?? '')) }, signal), { heavy: true });

  reg('ai_fill_suggest', (p, signal) => {
    const q = p as RpcParams<'ai_fill_suggest'>;
    return suggestFill({
      fields: Array.isArray(q.fields) ? q.fields : [],
      references: optPaths(q.references),
      note: str(q.note),
      instruction: str(q.instruction),
      guides: q.guides && typeof q.guides === 'object' ? q.guides : undefined,
    }, signal);
  }, { heavy: true });

  reg('ai_agent_step', (p, signal) => agentStep({
    system: String(p.system ?? ''),
    tools: Array.isArray(p.tools) ? (p.tools as AgentToolDef[]) : [],
    events: Array.isArray(p.events) ? (p.events as AgentEvent[]) : [],
  }, signal), { heavy: true });

  reg('ai_template_write', (p, signal) => writeFromTemplate({
    path: validatePath(String(p.path ?? '')),
    instruction: String(p.instruction ?? ''),
    references: optPaths(p.references),
    output_path: str(p.output_path),
  }, signal), { heavy: true });

  /** 작성실이 보내는 생성 옵션 (한 줄 맞춤·쪽 수 맞춤) */
  const genOf = (q: Partial<RpcParams<'ai_fit_lines'>>): GenerateParams => {
    const cover = q.cover && typeof q.cover === 'object' ? q.cover : undefined;
    return {
      markdown: String(q.markdown ?? ''),
      preset: str(q.preset),
      agency: str(q.agency),
      levels_from: q.levels_from ? validatePath(String(q.levels_from)) : undefined,
      profile_from: q.profile_from ? validatePath(String(q.profile_from)) : undefined,
      cover: q.cover === false ? false : cover ? { org: str(cover.org), date: str(cover.date) } : undefined,
      toc: typeof q.toc === 'boolean' ? q.toc : undefined,
      approval: Array.isArray(q.approval) ? q.approval.map(String) : undefined,
      page_numbers: typeof q.page_numbers === 'boolean' ? q.page_numbers : undefined,
      end_mark: typeof q.end_mark === 'boolean' ? q.end_mark : undefined,
      template_path: q.template_path ? validatePath(String(q.template_path)) : undefined,
      slogan: str(q.slogan),
    };
  };

  reg('ai_fit_lines', (p, signal) => fitLinesWithAi(genOf(p as Partial<RpcParams<'ai_fit_lines'>>), signal), { heavy: true });

  reg('ai_fit_pages', (p, signal) => fitPagesWithAi({ ...genOf(p as Partial<RpcParams<'ai_fit_pages'>>), pages: Number(p.pages) }, signal), { heavy: true });

  reg('ai_extract', (p, signal) => extractTable({
    paths: paths(p.paths, '표로 만들 문서'),
    columns: Array.isArray(p.columns) ? p.columns.map(String) : [],
    output_path: str(p.output_path),
  }, signal), { heavy: true });
}
