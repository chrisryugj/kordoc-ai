/** 64차 리뷰: 명부로 여러 장의 열·칸 짝 표에 caption 이 없어 화면 읽기 프로그램이 표 이름을 읽지 못했다 (CLAUDE.md "표에는 caption") */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ toast: () => {} }) }));
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string) => (m === "mail_merge_plan" ? {
    rows: 3, columns: [{ name: "성명", fields: ["성명"], sample: "김가온" }], fields: [{ name: "성명", column: "성명" }, { name: "기관명", org: "가온시" }], rejected: [],
  } : null)),
  errorText: (e: unknown) => String(e), isAbort: () => false,
}));
vi.mock("../../lib/native", () => ({ FILTERS: {}, pickFiles: async () => [] }));
const { MailMergeOptions } = await import("./MailMerge");
const { DEFAULT_OPTS } = await import("./tasks");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("명부 열과 양식 칸 짝 표", () => {
  it("표에 caption 이 있다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<MailMergeOptions opts={{ ...DEFAULT_OPTS, dataPath: "/가온/명부.xlsx" }} set={() => {}} />));
    const table = document.querySelector("table");
    expect(table).not.toBeNull();
    expect(table!.querySelector("caption")?.textContent?.trim()).toBeTruthy();
  });
});
