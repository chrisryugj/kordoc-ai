/** 65차 리뷰: 명부로 여러 장 미리보기가 같은 이름의 다른 칸(보호자 줄)에 남는 값·지우는 개인정보, 다른 칸 이름이 적힌 자리라 넣지 않는 열을 알린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ toast: () => {} }) }));
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string) => (m === "mail_merge_plan" ? {
    rows: 2, columns: [{ name: "성명", fields: ["성명"] }, { name: "휴대전화", fields: ["휴대전화"] }, { name: "성명(법인명)", fields: ["성명(법인명)"] }],
    fields: [{ name: "성명", column: "성명", value: "이한결" }, { name: "휴대전화", column: "휴대전화", clears: true }, { name: "비고" }],
    rejected: [], label_cells: [{ key: "성명(법인명)", label: "생년월일" }], same_left: ["휴대전화"],
  } : m === "list_printers" ? [] : null)),
  errorText: (e: unknown) => String(e), isAbort: () => false,
}));
vi.mock("../../lib/native", () => ({ FILTERS: {}, pickFiles: async () => [] }));
const { MailMergeOptions, MailMergeResult } = await import("./MailMerge");
const { DEFAULT_OPTS } = await import("./tasks");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("명부 미리보기 알림", () => {
  it("둘째 칸에 남는 이름, 지우는 번호, 넣지 않는 열을 적는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<MailMergeOptions opts={{ ...DEFAULT_OPTS, templatePath: "/가온/신청서.hwpx", dataPath: "/가온/명부.xlsx" }} set={() => {}} />));
    const t = document.body.textContent ?? "";
    expect(t).toContain("양식에 적힌 값이 모든 문서에 그대로 남습니다: 성명(이한결)");
    expect(t).toContain("적혀 있던 개인정보는 지웁니다: 휴대전화");
    expect(t).toContain("'성명(법인명)'(\"생년월일\" 칸)");
    expect(t).toContain("비워 두는 칸 1개: 비고");
    expect(t).toContain("같은 이름의 빈칸이 더 있어 앞 칸에만 넣는 열: '휴대전화'.");
  });

  it("만든 뒤에도 앞 칸에만 넣은 열을 알린다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<MailMergeResult message="" result={{ outputs: ["/가온/1.hwpx"], failed: [], output_dir: "/가온", same_left: ["성명"] }} />));
    expect(document.body.textContent).toContain("같은 이름의 빈칸이 더 있어 앞 칸에만 넣은 열: '성명'.");
  });
});
