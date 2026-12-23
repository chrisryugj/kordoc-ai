/** 작업 에이전트 맥락 — "이어서" 요청은 파일 이름만 말하므로 이 대화에서 만든 파일의 전체 경로를 실어야 한다 */

import { describe, it, expect, vi } from "vitest";

const MADE = "C:\\결과\\회신.hwpx";
const ATTACHED = "C:\\받은\\공문.hwpx";

vi.mock("./rpc", () => ({
  rpc: vi.fn(async (method: string, params?: { name?: string }) => {
    if (method === "agent_tools") return { system: "sys", tools: [] };
    if (method === "agent_tool_run") {
      return params?.name === "precheck"
        ? { output: "파일이나 폴더를 찾을 수 없습니다. 경로가 맞는지 확인하세요.", summary: "precheck 실패", isError: true }
        : { output: "저장함", summary: "한글 문서 만듦", files: [MADE] };
    }
    throw new Error(method);
  }),
}));

import { createWorkSkill } from "./work-agent";

const run = (s: Awaited<ReturnType<typeof createWorkSkill>>, name: string, input: Record<string, unknown> = {}) =>
  s.executeTool({ id: name, name, input } as never, new AbortController().signal);

describe("createWorkSkill 맥락", () => {
  it("만든 파일이 없으면 붙인 파일만", async () => {
    const s = await createWorkSkill({ files: () => [ATTACHED], onFiles: () => {} });
    const { context: ctx } = s.prepareTurn!("");
    expect(ctx).toContain(`- ${ATTACHED}`);
    expect(ctx).not.toContain("이 대화에서 만든 파일");
  });

  it("첨부 HWPX 보강은 먼저 본문을 읽고, 새 파일이 나온 뒤 완료한다", async () => {
    const s = await createWorkSkill({ files: () => [ATTACHED], onFiles: () => {} });
    const turn = s.prepareTurn!("이거 내용좀 한페이지 꽉채워줘");
    expect(turn.firstTool).toMatchObject({ name: "read_document", input: { path: ATTACHED } });
    expect(turn.context).toContain("한 쪽에 들어갈 분량");
    expect(s.verifyResponse!("문서 본문을 여기에 붙여 주세요.", [])).toEqual({
      retry: expect.stringContaining("본문이 read_document 결과에"),
      failure: expect.stringContaining("수정본 파일을 만들지 못했습니다"),
    });
    await run(s, "write_document");
    expect(s.verifyResponse!("수정본을 만들었습니다.", [])).toBeNull();
  });

  it("채팅에만 써 달라면 첨부 본문만 읽고, 무관한 작업은 선행 읽기를 하지 않는다", async () => {
    const s = await createWorkSkill({ files: () => [ATTACHED], onFiles: () => {} });
    expect(s.prepareTurn!("첨부 내용 보강해서 채팅에만 써 줘").firstTool?.name).toBe("read_document");
    expect(s.verifyResponse!("보강한 내용입니다.", [])).toBeNull();
    expect(s.prepareTurn!("이 파일을 PDF로 변환해 줘").firstTool).toBeUndefined();
    expect(s.prepareTurn!("첨부는 무시하고 내용을 보강해").firstTool).toBeUndefined();
  });

  it("보완할 점을 묻는 요청은 새 파일을 요구하지 않고, '확장자'는 보강 요청이 아니다", async () => {
    const s = await createWorkSkill({ files: () => [ATTACHED], onFiles: () => {} });
    for (const ask of ["첨부한 계획서에서 보완할 점 알려줘", "이 문서 보완사항 목록으로 정리해줘", "이 문서 내용 중 보완이 필요한 부분 짚어줘",
      "이 문서에서 보완해야 될 점 알려줘", "이 문서 다듬을 곳 알려줘", "내용 보강할 만한 부분 있어?", "첨부 내용 중에 보완이 필요해 보이는 곳 짚어줘",
      "이 문서 어떻게 다듬으면 좋을지 조언해줘", "이 문서 보강 방향 제안해줘"]) {
      expect(s.prepareTurn!(ask).firstTool?.name).toBe("read_document");
      expect(s.verifyResponse!("보완할 점은 세 가지입니다.", [])).toBeNull();
    }
    expect(s.prepareTurn!("이거 확장자 뭐야").firstTool).toBeUndefined();
    expect(s.prepareTurn!("첨부 내용을 두 배로 확장해 줘").firstTool?.name).toBe("read_document");
  });

  it("물음표·'알려줘'가 붙거나 보완할 점을 반영하라는 고쳐 쓰기 요청은 새 파일을 요구한다", async () => {
    const s = await createWorkSkill({ files: () => [ATTACHED], onFiles: () => {} });
    for (const ask of [
      "첨부 내용 보강해서 한 페이지로 채워줘?", "이 문서 한 페이지로 늘려줄 수 있어?", "이 문서 다듬어 줄래?",
      "보완할 점 반영해서 첨부 문서 다시 써줘", "첨부 문서 보완사항 반영해서 고쳐 써줘",
      "어디가 부족한지 보고 첨부 내용 보강해줘", "첨부 내용 보강하고 바뀐 곳 알려줘",
      "이 제안서 내용 다듬어", "첨부한 제안서 내용 보강 부탁해", "추진 방향 내용 보강 바랍니다", "이 문서 부족한 부분 보완하고 한 장으로 정리해 줘",
    ]) {
      expect(s.prepareTurn!(ask).firstTool?.name, ask).toBe("read_document");
      expect(s.verifyResponse!("보강했습니다.", []), ask).not.toBeNull();
    }
  });

  it("도구가 만든 파일은 다음 요청 맥락에 전체 경로로 남는다 (한 번만)", async () => {
    const s = await createWorkSkill({ files: () => [], onFiles: () => {} });
    s.prepareTurn!("");
    await run(s, "write_document");
    await run(s, "write_document");
    const { context: ctx } = s.prepareTurn!("");
    expect(ctx).toContain("이 대화에서 만든 파일");
    expect(ctx.split(`- ${MADE}`).length - 1).toBe(1);
  });

  it("경로를 못 찾은 실패에는 쓸 수 있는 전체 경로를 붙인다 (바꿔 넣지는 않음)", async () => {
    const s = await createWorkSkill({ files: () => [ATTACHED], onFiles: () => {} });
    s.prepareTurn!("");
    await run(s, "write_document");
    const r = await run(s, "precheck", { path: "[New file]" });
    expect(r.isError).toBe(true);
    expect(r.output).toContain(`- ${ATTACHED}`);
    expect(r.output).toContain(`- ${MADE}`);
  });
});

describe("createWorkSkill 범위(scope)", () => {
  it("만든 파일은 scope.made 로 따로 넘긴다: 결과 열기는 이것만 연다 (붙인 문서는 made 에 없다)", async () => {
    const { rpc } = await import("./rpc");
    const sent = () => (vi.mocked(rpc).mock.calls.filter((c) => c[0] === "agent_tool_run").at(-1)![1] as { scope: { files: string[]; made: string[] } }).scope;
    const s = await createWorkSkill({ files: () => [ATTACHED], onFiles: () => {}, outputs: ["C:\\결과\\지난 요약.hwpx"] });
    await run(s, "write_document");
    expect(sent().made).toEqual(["C:\\결과\\지난 요약.hwpx"]);
    await run(s, "open_result", { path: MADE });
    expect(sent().made).toEqual(["C:\\결과\\지난 요약.hwpx", MADE]);
    expect(sent().made).not.toContain(ATTACHED);
    expect(sent().files).toContain(ATTACHED);
  });
});
