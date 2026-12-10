/** 52차 리뷰 화면: 서식 채우기
 *  L8 같은 이름 칸이 둘이면 입력은 앞 칸 하나인데 "양식 기존 값"은 뒤 칸 값(다른 자리 글)을 보였다
 *  H2 이름이 다른 칸에 넣은 값(elsewhere)이 있어도 "다시 읽어 확인함"을 붙였다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/kordoc-preview", () => ({
  KordocPreview: class {
    async open() { return { pageCount: 1 }; }
    async render() { return { text: async () => "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>" }; }
    dispose() {}
  },
}));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: () => new Uint8Array() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("../../lib/native", () => ({ pickSavePath: async () => null }));
const { FillWizard } = await import("./FillWizard");

// 실서식(위험물 사용중지 신고서)처럼 "신고인" 칸이 둘: 신고인 주소 칸과 처리 절차 표의 칸
const schema = {
  success: true, fillable: true, confidence: 1, doc_b64: "AA==",
  fields: [
    { label: "신고인", value: "주소\n(전화번호 )", type: "text", empty: false },
    { label: "신청", value: "", type: "text", empty: true },
    { label: "신고인", value: "처리기관", type: "text", empty: false },
  ],
};
const verification = { reparse_ok: true, changed_blocks: 1 };
const fillRes = { success: true, filled: [{ label: "신청인", value: "2026. 12. 10." }], unmatched: [], output_path: "", verification, elsewhere: [{ key: "신청", label: "신청인" }] };
const sidecarCall = vi.fn(async (m: string) => (m === "form_schema" ? schema : fillRes));

let root: Root | null = null;
beforeAll(() => { if (hasDom) Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const open = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(
    <FillWizard file={{ name: "신고서.hwpx", path: "/가온시/신고서.hwpx" } as never} sidecarCall={sidecarCall} outputDir="" saveDir=""
      showToast={() => {}} onClose={() => {}} onOpenFolder={() => {}} />,
  ));
  for (let i = 0; i < 10 && !document.querySelector('input[data-kd-field="신청"]'); i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

describe.skipIf(!hasDom)("52차 서식 채우기 화면", () => {
  it("같은 이름 칸이 둘이면 입력 칸의 기존 값은 그 입력이 가리키는 앞 칸의 값이다", async () => {
    await open();
    const input = document.querySelector<HTMLInputElement>('input[data-kd-field="신고인"]')!;
    expect(input.placeholder).toContain("주소");
    expect(input.value).not.toBe("처리기관");
    expect(input.value).toContain("주소");
  });

  it("이름이 다른 칸에 넣은 값이 있으면 \"다시 읽어 확인함\" 대신 그 자리를 알린다", async () => {
    await open();
    const input = document.querySelector<HTMLInputElement>('input[data-kd-field="신청"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "2026. 12. 10.");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // 값을 고치고 0.7초 쉬면 미리보기에 넣는다
    await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
    expect(sidecarCall).toHaveBeenCalledWith("form_fill", expect.anything(), expect.anything());
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("다시 읽어 확인함");
    expect(text).toContain("이름이 다른 칸에 넣었습니다: 신청 → 신청인 칸");
  });
});
