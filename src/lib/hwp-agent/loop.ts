/**
 * 편집기 AI 루프 — 사용자 요청 하나를 끝까지: 모델 한 차례(ai_agent_step) → 요청한 도구를 편집기에서 실행 → 결과를 돌려
 * 다음 차례 … 도구 호출 없이 답하면 끝. 마지막 답이 하지 않은 편집을 했다고 말하면 한 번만 되묻는다(skill.verifyResponse).
 * 대화(events)는 부른 쪽이 쥐고 다음 요청에 이어 쓴다.
 */

import { rpc } from "../rpc";
import type { RpcParams } from "../contract";
import { EditorTimeoutError } from "../hwp-editor";
import type { AgentSkill, AgentToolCall, ExecutedToolCall } from "./types";

export type AgentEvent = RpcParams<"ai_agent_step">["events"][number];

/** 요청 하나에서 모델 차례 상한 — 고장 난 모델이 도구를 끝없이 부르지 않게 */
export const MAX_STEPS = 24;
/** 같은 도구 호출(이름·값이 모두 같음)이 이만큼 이어지면 멈춘다 */
export const SAME_CALLS = 3;
/** 같은 값을 다시 써도 문서가 그대로인 도구 (되풀이 판정) */
const OVERWRITES = new Set(["rewrite_paragraph", "fill_cells", "fill_field", "format_text", "format_paragraphs", "apply_style", "edit_style"]);
/** 부른 도구가 모두 실패한 차례가 이만큼 이어지면 멈춘다 */
export const FAILED_STEPS = 5;
/** 이어 보내는 대화의 글자 상한 — 로컬 모델은 맥락이 짧아(4K~8K 토큰) 넘치면 지시문이 잘려 답 형식이 깨진다 */
export const HISTORY_CHARS = 24_000;

/** 지난 요청의 문서 맥락은 빼고(그새 문서가 바뀌었다), 그래도 길면 가장 오래된 요청부터 통째로 덜어낸다 */
export function trimHistory(events: AgentEvent[], limit = HISTORY_CHARS): void {
  for (const e of events) if (e.role === "user" && "context" in e) delete (e as { context?: string }).context;
  const size = () => events.reduce((n, e) => n + JSON.stringify(e).length, 0);
  while (size() > limit) {
    // 루프가 넣은 되묻기(auto)는 요청 경계가 아니다
    const next = events.findIndex((e, i) => i > 0 && e.role === "user" && !e.auto);
    if (next < 0) break;
    events.splice(0, next);
  }
}

/** 보낼 대화: 이어진 사용자 차례는 하나로 합친다 (되돌리기 알림 뒤의 새 요청 등).
 *  차례가 번갈아 와야 받는 서버·모델은 사용자 차례가 연달아 오면 대화를 거절한다 */
export function wireEvents(events: AgentEvent[]): AgentEvent[] {
  const out: AgentEvent[] = [];
  for (const e of events) {
    const prev = out[out.length - 1];
    if (e.role === "user" && prev?.role === "user") {
      const context = ("context" in e && e.context) || ("context" in prev && prev.context);
      out[out.length - 1] = { role: "user", text: `${prev.text}\n\n${e.text}`, ...(context ? { context } : {}) };
    } else out.push(e);
  }
  return out;
}

/** 도구가 던진 오류의 활동 줄 — 내부 도구 이름은 내지 않고, 영어 원문도 내지 않는다 (모델은 output 으로 원문을 받는다) */
export function failSummary(e: unknown): string {
  const msg = (e instanceof Error ? e.message : String(e)).trim();
  return /[가-힣]/.test(msg) ? `하지 못함 · ${msg.slice(0, 40)}` : "하지 못함";
}

/** 읽기만 하는 도구 (시간 초과·멈춤에도 문서가 바뀌지 않았다) */
const READ_TOOL = /^(?:read|find|list|search|get|check)_/;
const STOPPED_MAYBE ="멈췄습니다. 멈출 때 하던 일은 이미 적용됐을 수 있으니 결과를 확인하세요.";
/** 멈춘 요청의 화면 글 (고치기 도중에 멈췄으면 적용됐을 수 있다고) */
export const stoppedText = (e: unknown): string => (e instanceof Error && e.message === STOPPED_MAYBE ? STOPPED_MAYBE : "멈췄습니다.");

/** p 와 멈추기 신호 가운데 먼저 오는 것 (p 는 계속 돌 수 있다) */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  const stopped = () => new DOMException("멈췄습니다", "AbortError");
  if (signal.aborted) { p.catch(() => {}); return Promise.reject(stopped()); }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(stopped());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => { signal.removeEventListener("abort", onAbort); resolve(v); },
      (e) => { signal.removeEventListener("abort", onAbort); reject(e); },
    );
  });
}

export interface RunHooks {
  /** 모델이 쓴 글 (차례마다 마지막 글로 바뀐다) */
  onText(text: string): void;
  /** 도구 하나를 실행했다 (활동 줄) */
  onTool(t: { name: string; summary: string; isError: boolean }): void;
  /** 한 차례의 도구를 다 돌렸다 (대화 저장은 여기서 한 번: 도구마다 저장하면 한 차례 3,000개에 3,000번 썼다) */
  onStepEnd?(): void;
}

/** 활동 줄은 최근 이만큼만 그리고 앞은 접는다 (한 요청에 수백 줄이 쌓일 수 있다) */
export const SHOWN_STEPS = 30;

/** cut: 일을 다 하지 못하고 루프가 끊었다 (되풀이·연속 실패·차례 상한). 부른 쪽이 "끝남"으로 그리지 않게 */
export interface RunResult { text: string; redacted: number; cut?: boolean }

export async function runAgent(opts: {
  skill: AgentSkill;
  events: AgentEvent[];
  request: string;
  signal: AbortSignal;
  hooks: RunHooks;
}): Promise<RunResult> {
  const { skill, events, signal, hooks } = opts;
  const prepared = skill.prepareTurn?.(opts.request);
  const context = prepared?.context ?? skill.buildContext?.() ?? "";
  trimHistory(events);
  const mark = events.length;
  events.push({ role: "user", text: opts.request, ...(context ? { context } : {}) });
  const executed: ExecutedToolCall[] = [];
  /** 이 요청에서 이미 한 모두 바꾸기(찾을 글·바꿀 글): 바꿀 글에 찾을 글이 들면 다시 할 때마다 겹쳐 "광진구구구…" 가 됐다
   *  (차례마다 보내도, find_text 와 번갈아 보내도 결과가 달라 되풀이로 세지 못했다) */
  const replacedAll = new Set<string>();
  let corrected = false;
  let text = "";
  let redacted = 0;
  // 헛도는 모델을 일찍 멈춘다: 같은 도구를 같은 값으로 되풀이하거나, 부르는 도구마다 실패하는 차례가 이어질 때.
  // 차례 상한(MAX_STEPS)까지 두면 그동안 AI 사용량만 쓰고 사용자는 몇 분을 기다린다
  let lastCalls = "";
  let sameCalls = 0;
  let failedSteps = 0;
  /** 답을 기다리던 도구 (멈추면 그 도구는 적용됐을 수 있다) */
  let inFlight = "";
  const steps = async (): Promise<RunResult> => {
    for (let step = prepared?.firstTool ? -1 : 0; step < MAX_STEPS; step++) {
      if (signal.aborted) throw new DOMException("멈췄습니다", "AbortError");
      const firstTool = step === -1 ? prepared?.firstTool : undefined;
      const turn = firstTool
        ? { text: "", calls: [{ ...firstTool, inputError: undefined }], redacted: 0, dropped: 0 }
        : await rpc("ai_agent_step", { system: skill.systemPrompt, tools: skill.tools, events: wireEvents(events) }, { signal });
      redacted += turn.redacted;
      events.push({ role: "assistant", text: turn.text, calls: turn.calls.map(({ id, name, input }) => ({ id, name, input })) });
      if (!turn.calls.length) {
        const fix = skill.verifyResponse?.(turn.text || text, executed) ?? null;
        if (fix && !corrected) {
          corrected = true;
          events.push({ role: "user", text: typeof fix === "string" ? fix : fix.retry, auto: true });
          continue;
        }
        if (fix && typeof fix !== "string") return stop(fix.failure);
      }
      if (turn.text) { text = turn.text; hooks.onText(text); }
      if (!turn.calls.length) return { text, redacted };
      const results: Array<{ id: string; name: string; output: string; isError?: boolean }> = [];
      let changed = false;
      /** 이 차례에 문단·줄 번호를 바꾼 도구 (뒤 호출은 모델이 그 전 번호로 적었다) */
      let shiftedBy = "";
      /** 번호가 바뀌어 막은 호출이 있었다: 문서를 바꾼 차례라도 되풀이로 센다 (같은 묶음을 다시 보내면 넣기만 거듭 돌았다) */
      let blocked = false;
      /** 다시 부르면 또 더해지는 호출을 했다 (문단·표·줄 넣기, 새 파일 만들기: ToolExecution.adds) */
      let additive = false;
      /** 이 차례에 이미 한 호출(이름 + 값) — 작은 모델이 같은 호출을 배열에 여러 번 넣으면 새 파일이 그만큼 생겼다 */
      const doneKeys = new Set<string>();
      /** 이 차례에 성공한 고치기 (뒤 호출의 순번이 달라졌는지 skill.renumbers 로 본다) */
      const edits: AgentToolCall[] = [];
      for (const call of turn.calls) {
        if (signal.aborted) throw new DOMException("멈췄습니다", "AbortError");
        const key = `${call.name}\u0000${JSON.stringify(call.input ?? {})}`;
        if (doneKeys.has(key)) {
          results.push({ id: call.id, name: call.name, output: "같은 호출을 이 차례에 이미 했습니다. 다시 부르지 마세요.", isError: true });
          hooks.onTool({ name: call.name, summary: "같은 일을 한 번 더 하려 해 건너뜀", isError: true });
          continue;
        }
        doneKeys.add(key);
        if (shiftedBy) {
          // 같은 차례의 뒤 호출을 옛 번호대로 돌리면 엉뚱한 문단·줄을 고친다("0.2 뒤에 두 문단 넣고 0.6 고쳐" → 원래 0.4 를 고침)
          const why = `앞의 ${shiftedBy} 는 이미 했고(다시 부르지 마세요), 그 때문에 문단·줄 번호가 바뀌어 이 호출은 하지 않았습니다. read_document·read_table 로 자리를 다시 확인한 뒤 이 호출만 다음 차례에 부르세요.`;
          blocked = true;
          results.push({ id: call.id, name: call.name, output: why, isError: true });
          hooks.onTool({ name: call.name, summary: "번호가 바뀌어 다음 차례로 미룸", isError: true });
          continue;
        }
        const moved = skill.renumbers && edits.find((e) => skill.renumbers!(e, call));
        if (moved) {
          // 모델은 찾기 결과의 순번을 이 차례 앞의 문서로 적었다: 앞 바꾸기가 그 글을 없애거나 새로 만들면 순번이 당겨져
          // 엉뚱한 곳을 고쳤다("②·④ 바꿔" → ②·⑤ 가 바뀜)
          blocked = true;
          results.push({ id: call.id, name: call.name, output: `앞의 ${moved.name} 로 글이 바뀌어 이 호출의 순번(occurrence)이 달라졌을 수 있어 하지 않았습니다(앞 호출은 이미 했으니 다시 부르지 마세요). find_text 로 다시 찾아 순번을 확인한 뒤 이 호출만 다음 차례에 부르세요.`, isError: true });
          hooks.onTool({ name: call.name, summary: "순번이 바뀌었을 수 있어 다음 차례로 미룸", isError: true });
          continue;
        }
        if (call.inputError) {
          results.push({ id: call.id, name: call.name, output: call.inputError, isError: true });
          // 엔진의 인자 오류 글에는 도구·인자 이름이 들어 있다: 모델에는 그대로, 활동 줄에는 사람 말로
          hooks.onTool({ name: call.name, summary: "AI가 보낸 값이 맞지 않음", isError: true });
          continue;
        }
        const inp = (call.input ?? {}) as { all?: unknown; find?: unknown; replace?: unknown };
        const allKey = call.name === "replace_text" && inp.all === true ? JSON.stringify([inp.find, inp.replace ?? ""]) : "";
        if (allKey && replacedAll.has(allKey)) {
          blocked = true;
          results.push({ id: call.id, name: call.name, output: "이 요청에서 같은 모두 바꾸기를 이미 했습니다. 다시 하면 바꾼 글이 또 바뀝니다. 다시 부르지 마세요.", isError: true });
          hooks.onTool({ name: call.name, summary: "같은 모두 바꾸기를 또 하려 해 건너뜀", isError: true });
          continue;
        }
        // 모두 바꾸기 키는 실행 전에 적는다: 던진 오류(편집기 오류·시간 초과)는 편집이 들어갔을 수 있다. 연산이 거절한 것({ error })만 뒤에서 지운다
        if (allKey) replacedAll.add(allKey);
        let out;
        let thrown = false;
        inFlight = call.name;
        try {
          // 멈추기는 도구 호출과 겨룬다: 편집기 연산은 신호를 보지 않아 멈추기를 눌러도 시간 제한(120초)까지 기다렸다
          out = await raceAbort(skill.executeTool({ id: call.id, name: call.name, input: call.input }, signal), signal);
        } catch (e) {
          // 멈추기를 눌러 끊긴 도구는 실패가 아니다 (실패로 적으면 진행 줄에 가짜 실패가 뜬다)
          if (signal.aborted) throw new DOMException("멈췄습니다", "AbortError");
          if (e instanceof EditorTimeoutError && !READ_TOOL.test(call.name)) {
            // 시간 초과는 실패가 아니라 모름이다: 편집기는 그 일을 끝까지 했을 수 있다(큰 문서 모두 바꾸기). 모델이 다시 하면 두 번 들어가니
            // 루프를 끊고 사용자에게 확인하게 한다
            executed.push({ name: call.name, ok: true });
            const note = "편집기가 시간 안에 답하지 않아 멈췄습니다. 마지막 고치기는 적용됐을 수 있으니 문서를 확인한 뒤 필요하면 다시 요청하세요.";
            results.push({ id: call.id, name: call.name, output: note, isError: true });
            hooks.onTool({ name: call.name, summary: "시간 초과 · 적용됐을 수 있음", isError: true });
            for (const rest of turn.calls.slice(turn.calls.indexOf(call) + 1)) results.push({ id: rest.id, name: rest.name, output: "앞 호출이 시간 초과로 끊겨 하지 않았습니다.", isError: true });
            events.push({ role: "tool", results });
            inFlight = "";
            return stop(note);
          }
          out = { output: e instanceof Error ? e.message : String(e), isError: true, summary: failSummary(e) };
          thrown = true;
        }
        inFlight = "";
        executed.push({ name: call.name, ok: !out.isError });
        if (allKey && out.isError && !thrown) replacedAll.delete(allKey);
        if (out.mutated) changed = true;
        if (out.mutated && !out.isError) edits.push({ id: call.id, name: call.name, input: call.input });
        if (!out.isError && skill.reshapes?.has(call.name)) shiftedBy = call.name;
        if (!out.isError && out.adds) additive = true;
        results.push({ id: call.id, name: call.name, output: out.output, ...(out.isError ? { isError: true } : {}) });
        hooks.onTool({ name: call.name, summary: out.summary, isError: !!out.isError });
      }
      // 엔진이 한 차례 상한을 넘은 호출을 뺐다: 모델에는 나눠 부르라고, 활동 줄에는 한 줄로
      if (turn.dropped) {
        const all = turn.calls.length + turn.dropped;
        results.push({ id: "dropped", name: "too_many_calls", output: `이 차례에 도구를 ${all}개 불러 앞 ${turn.calls.length}개만 했습니다. 나머지 ${turn.dropped}개는 하지 않았습니다. 남은 일이 있으면 다음 차례부터 ${turn.calls.length}개 안으로 나눠 부르세요.`, isError: true });
        hooks.onTool({ name: "too_many_calls", summary: `한 번에 ${all}개를 불러 ${turn.dropped}개는 하지 않음`, isError: true });
      }
      events.push({ role: "tool", results });
      hooks.onStepEnd?.();
      if (firstTool) {
        if (results[0]?.isError) return stop("첨부 문서를 읽지 못했습니다. 위에 나온 파일 오류를 확인한 뒤 다시 보내세요.");
        continue;
      }
      // 되풀이: 같은 호출에 같은 결과가 왔고 바뀐 것도 없다 (한 곳씩 차례로 바꾸는 편집처럼 문서를 바꾼 차례는 세지 않는다)
      // 단, 더하는 호출(문단 넣기·새 파일)은 문서를 바꿨어도 같은 값이면 센다: 결과 글은 새 번호·새 파일 이름이라 매번 달라
      // 약한 모델이 같은 넣기를 차례마다 보내면 상한(24번)까지 같은 문단·파일이 쌓였다
      const callSig = JSON.stringify(turn.calls.map((c) => [c.name, c.input]));
      // 덮어쓰기 도구(같은 값을 다시 써도 문서가 그대로)는 문서를 바꾼 차례라도 이름·인자·결과가 같으면 센다: 같은 rewrite_paragraph 를
      // 차례마다 보내면 상한(24번)까지 돌았다. 첫 곳 바꾸기·같은 번호 줄 지우기는 같은 호출로 차례차례 나아가니 세지 않는다
      const overwrite = turn.calls.every((c) => OVERWRITES.has(c.name));
      const sig = additive ? `+${callSig}` : changed && !blocked && !overwrite ? "" : JSON.stringify([turn.calls.map((c) => [c.name, c.input]), results.map((r) => r.output)]);
      sameCalls = sig && sig === lastCalls ? sameCalls + 1 : 1;
      lastCalls = sig;
      failedSteps = results.every((r) => r.isError) ? failedSteps + 1 : 0;
      if (sameCalls >= SAME_CALLS) return stop("같은 일을 되풀이해 멈췄습니다. 요청을 조금 바꾸거나 나눠서 다시 시도하세요.");
      if (failedSteps >= FAILED_STEPS) return stop("도구가 계속 실패해 멈췄습니다. 위 진행 줄의 실패 까닭을 확인하고 다시 시도하세요.");
    }
    // 모델이 도구와 함께 쓴 중간 글이 있어도 멈췄다고 알린다 (그 글만 보이면 일이 다 끝난 것처럼 읽힌다)
    const note = "도구를 너무 여러 번 불러 멈췄습니다. 남은 일은 요청을 나눠 다시 시도하세요.";
    return stop(text ? `${text}\n\n${note}` : note);
  };
  // 도구 결과(엔진에서는 사용자 차례)로 끝난 채 두면 다음 요청과 사용자 차례가 연달아 간다 → 사용자에게 보인 그 말을 답 차례로 남긴다
  const stop = (say: string) => {
    events.push({ role: "assistant", text: say, calls: [] });
    return { text: say, redacted, cut: true };
  };
  try {
    return await steps();
  } catch (e) {
    // 멈추거나 실패한 요청은 짝이 안 맞는 채로 남는다(답 없는 요청, 결과 없는 도구 호출) → 다음 요청에서 모델이 헷갈리거나
    // 서버가 대화를 거부한다. 이 요청을 걷어 내고, 그 전에 실제로 한 일이 있으면 한 줄로만 남긴다
    events.length = mark;
    const did = executed.filter((x) => x.ok).map((x) => x.name);
    const maybe = inFlight && !READ_TOOL.test(inFlight) ?` 멈출 때 답을 기다리던 ${inFlight} 는 적용됐을 수 있습니다.` : "";
    if (did.length || maybe) events.push({ role: "user", text: opts.request }, { role: "assistant", text: `(중간에 멈췄습니다.${did.length ? ` 그 전에 실행한 도구: ${did.join(", ")}.` : ""}${maybe})`, calls: [] });
    if (maybe && e instanceof Error && e.name === "AbortError") throw new DOMException(STOPPED_MAYBE, "AbortError");
    throw e;
  }
}
