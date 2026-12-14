/** 65차: 항목 뽑기에서 비운 칸 알림이 같은 문서의 "● 남음"·"일부만 읽음"을 덮어, 그 줄만 보면 ● 가 남은 것을 몰랐다 */
import { expect, it, vi } from "vitest";
import type { FileEntry } from "../../lib/contract";

vi.mock("../../lib/mock-sidecar", () => ({
  mockCall: async () => ({
    rows: [{}, {}, {}], output_path: "/out/항목 뽑기.xlsx", failed: [],
    masked: ["/in/a.hwpx"], partial: ["/in/b.hwpx"], blanked: ["/in/a.hwpx", "/in/b.hwpx", "/in/c.hwpx"].map((path) => ({ path, columns: ["금액", "담당"] })),
  }),
}));

const { runTask } = await import("./runners");

it("비운 칸·● 남음·일부만 읽음을 한 줄에 함께 적는다", async () => {
  const rows = new Map<string, { note?: string; warn?: boolean }>();
  const files = ["a", "b", "c"].map((n) => ({ path: `/in/${n}.hwpx`, name: `${n}.hwpx`, format: "hwpx", size: 1 }) as FileEntry);
  await runTask("extract", { signal: new AbortController().signal, onProgress: () => {}, files, opts: { columns: "금액, 담당" } as never, setRow: (p, s) => rows.set(p, s) });
  expect(rows.get("/in/a.hwpx")).toMatchObject({ warn: true, note: expect.stringMatching(/비워 둠: 금액, 담당.*● 남음/) });
  expect(rows.get("/in/b.hwpx")).toMatchObject({ warn: true, note: expect.stringMatching(/비워 둠: 금액, 담당.*일부만 읽음/) });
  expect(rows.get("/in/c.hwpx")?.note).toBe("비워 둠: 금액, 담당. 원문에서 옮기세요");
});
