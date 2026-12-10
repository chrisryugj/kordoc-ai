/** 편집기 AI 루프의 모양 (loop.ts·tools.ts 공용) */

export interface AgentToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AgentToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

/** 도구 하나를 실행한 결과 — output 은 모델이 읽고, summary 는 활동 줄에 보인다 */
export interface ToolExecution {
  output: string;
  summary: string;
  isError?: boolean;
  /** 문서를 바꿨다 */
  mutated?: boolean;
  /** 같은 호출을 또 하면 또 더해진다 (새 파일을 만들었다·문단을 넣었다). 루프가 같은 호출의 되풀이를 센다 */
  adds?: boolean;
}

export interface ExecutedToolCall {
  name: string;
  ok: boolean;
}

export interface AgentSkill {
  systemPrompt: string;
  tools: AgentToolDef[];
  executeTool(call: AgentToolCall, signal?: AbortSignal): Promise<ToolExecution>;
  buildContext?(): string;
  /** 요청을 보내기 전에 앱이 실행할 읽기 도구와 이번 요청의 맥락 */
  prepareTurn?(request: string): { context: string; firstTool?: AgentToolCall };
  /** 도구 없이 끝낸 답이 하지 않은 편집을 했다고 말하면, 모델에게 다시 보낼 한 줄 */
  verifyResponse?(text: string, executed: ExecutedToolCall[]): string | { retry: string; failure: string } | null;
  /** 성공하면 문단·줄 번호가 바뀌는 도구. 한 차례에 이것 뒤로 온 호출은 옛 번호라 실행하지 않고 다시 읽게 한다 */
  reshapes?: ReadonlySet<string>;
  /** 같은 차례에 앞서 성공한 고치기(earlier) 때문에 later 의 순번(occurrence)이 달라졌을 수 있다. 그러면 later 는 하지 않고 다시 찾게 한다 */
  renumbers?(earlier: AgentToolCall, later: AgentToolCall): boolean;
}
