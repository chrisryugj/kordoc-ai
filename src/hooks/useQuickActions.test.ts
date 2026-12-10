/** 빠른 동작이 일부만 실패해 창에서 이어 할 때 넘기는 파일: 파일마다 하는 일은 실패한 것만, 합치기는 전부 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), useCallback: (f: unknown) => f, useEffect: () => undefined, useRef: (v: unknown) => ({ current: v }), useState: (v: unknown) => [v, () => undefined] }));
const app = vi.hoisted(() => ({ ready: true, settings: { org: {}, convert: { output_dir: "" } }, startBatch: vi.fn(), startPdf: vi.fn(), go: vi.fn(), toast: vi.fn() }));
vi.mock("../state/app", () => ({ useApp: () => app }));
vi.mock("../lib/rpc", () => ({ errorText: (e: { message?: string }) => String(e?.message ?? e), invokeCmd: vi.fn(async () => undefined), isAbort: () => false, rpc: vi.fn() }));
vi.mock("../lib/native", () => ({ notifyQuick: vi.fn(async () => true) }));
vi.mock("../components/workbench/tools/ReviewTool", () => ({ keepFromSettings: () => [] }));
vi.mock("../components/ui/useAsk", () => ({ askQuit: vi.fn(), useAsk: () => ({ ask: vi.fn(), dialog: null }) }));
vi.mock("../lib/quit", () => ({ onQuitGuard: () => () => undefined }));
vi.mock("../lib/quick-actions", async (orig) => ({
  ...(await orig<typeof import("../lib/quick-actions")>()),
  // 세 파일 중 b 하나만 실패 (a·c 는 결과를 이미 만듦)
  runQuick: vi.fn(async () => ({ ok: 2, failed: [{ path: "/d/b.hwpx", error: "읽지 못함" }], message: "2개 완료" })),
}));
import { useQuickActions } from "./useQuickActions";

const handed = async () => {
  for (let i = 0; i < 100 && !app.startBatch.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 10));
  return app.startBatch.mock.calls[0]?.[0] as { paths: string[]; task: string };
};

describe("빠른 동작 일부 실패", () => {
  beforeEach(() => app.startBatch.mockClear());
  it("개인정보 가리기는 실패한 파일만 서무 도구에 넘긴다 (다 넘기면 시작을 누를 때 된 파일의 사본을 또 만든다)", async () => {
    useQuickActions().run("redact", ["/d/a.hwpx", "/d/b.hwpx", "/d/c.hwpx"]);
    expect((await handed()).paths).toEqual(["/d/b.hwpx"]);
  });
  it("합치기는 전부 넘긴다 (한 결과에 다 들어가야 한다)", async () => {
    useQuickActions().run("hwpmerge", ["/d/a.hwpx", "/d/b.hwpx", "/d/c.hwpx"]);
    expect(await handed()).toMatchObject({ paths: ["/d/a.hwpx", "/d/b.hwpx", "/d/c.hwpx"], task: "merge" });
  });
});
