/** 98차 k02: 항목 뽑기에서 화면에 보이지 않는 글이 든 문서를 그 줄에 알린다. 비운 칸·● 남음과 함께 적는다 */
import { expect, it, vi } from "vitest";
import type { FileEntry } from "../../lib/contract";

vi.mock("../../lib/mock-sidecar", () => ({
  mockCall: async () => ({
    rows: [{}, {}, {}], output_path: "/out/항목 뽑기.xlsx", failed: [],
    unseen: ["/in/a.hwpx", "/in/b.hwpx"], masked: ["/in/b.hwpx"], blanked: [{ path: "/in/b.hwpx", columns: ["금액"] }],
  }),
}));

const { runTask } = await import("./runners");

it("숨은 글이 든 문서의 줄에 알림을 적고, 다른 알림을 덮지 않는다", async () => {
  const rows = new Map<string, { note?: string; warn?: boolean }>();
  const files = ["a", "b", "c"].map((n) => ({ path: `/in/${n}.hwpx`, name: `${n}.hwpx`, format: "hwpx", size: 1 }) as FileEntry);
  const done = await runTask("extract", { signal: new AbortController().signal, onProgress: () => {}, files, opts: { columns: "금액, 담당" } as never, setRow: (p, s) => rows.set(p, s) });
  expect(rows.get("/in/a.hwpx")).toMatchObject({ warn: true, note: "화면에 보이지 않는 글이 든 문서: 원문과 견주세요" });
  expect(rows.get("/in/b.hwpx")?.note).toMatch(/비워 둠: 금액.*● 남음.*보이지 않는 글/);
  expect(rows.get("/in/c.hwpx")).toEqual({ status: "ok" });
  expect((done as { message?: string } | null)?.message).toMatch(/2개 문서.*보이지 않는 글/);
});
