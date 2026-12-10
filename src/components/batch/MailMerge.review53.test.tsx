/** 53차 리뷰 N1 화면: 명부로 여러 장 만들기의 실패 알림이 명부 줄만 적어, 순번 이름(청구서_1, 청구서_2)일 때 어느 파일이 빠졌는지 몰랐다
 *  → 몇 번째 문서인지와 명부 줄을 같이 적는다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ toast: () => {}, openDocs: () => {} }) }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => []), errorText: (e: unknown) => String(e), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ FILTERS: {}, pickFiles: async () => [] }));
const { MailMergeResult } = await import("./MailMerge");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("명부로 여러 장 만들기 결과", () => {
  it("만들지 못한 줄은 몇 번째 문서인지와 명부 줄을 같이 알린다", () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const result = { outputs: [], failed: [{ row: 5, seq: 4, error: "양식에 넣을 값이 비어 있습니다." }], output_dir: "", rejected: [] };
    act(() => root!.render(<MailMergeResult message="한 장도 만들지 못했습니다." result={result} />));
    expect(document.body.textContent).toContain("4번째(명부 5행): 양식에 넣을 값이 비어 있습니다.");
  });
});
