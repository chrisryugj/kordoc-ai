/** 65차 리뷰 화면: 서식 채우기
 *  상자가 하나뿐인 "□ 위 내용에 동의합니다" 칸에 "☑" 만 보내 동의 문구가 지워졌다 → 고른 상자만 바꾼 칸 글 전체를 보낸다
 *  명부의 성별 값(여)이 선택지 칸에 글로 들어와 체크를 눌러도 바뀌지 않았다 → 같은 선택지를 고른다 */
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
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => "/가온시/명부.csv" }));
vi.mock("../../lib/native", () => ({ pickSavePath: async () => ({ path: "/가온시/결과.hwpx", overwrite: false }) }));
const { FillWizard } = await import("./FillWizard");

const field = (label: string, value: string, type: string, row: number) => ({ label, value, type, empty: !value, row, col: 0, table: 0 });
let fields = [field("동의 여부", "□ 위 내용에 동의합니다", "checkbox", 1), field("확인", "□", "checkbox", 2)];
let roster = { header: ["성별", "구분"], rows: [{ row: 2, cells: ["여", "기타"] }] };
const answers: Record<string, () => unknown> = {
  form_schema: () => ({ success: true, fillable: true, confidence: 1, doc_b64: "AA==", fields }),
  roster_read: () => roster,
  form_fill: () => ({ success: true, filled: [], unmatched: [], output_path: "", verification: { reparse_ok: true, changed_blocks: 0 } }),
};
const sidecarCall = vi.fn(async (m: string, _p?: Record<string, unknown>) => answers[m]?.());
const showToast = vi.fn();

let root: Root | null = null;
beforeAll(() => { if (hasDom) Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; sidecarCall.mockClear(); showToast.mockClear(); });

const open = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(
    <FillWizard file={{ name: "동의서.hwpx", path: "/가온시/동의서.hwpx" } as never} sidecarCall={sidecarCall} outputDir="" saveDir="" showToast={showToast} onClose={() => {}} onOpenFolder={() => {}} />,
  ));
  for (let i = 0; i < 10 && !document.querySelector("[data-kd-field]"); i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const boxes = () => [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 900)); });
const sent = () => sidecarCall.mock.calls.filter((c) => c[0] === "form_fill").at(-1)![1]!.values;
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;

describe.skipIf(!hasDom)("상자 하나와 글이 든 칸", () => {
  it("동의 문구를 지킨 칸 글 전체를 보내고, 상자 글자뿐인 칸은 ☑ 하나를 보낸다", async () => {
    await open();
    expect(boxes().map((b) => b.closest("label")?.textContent?.trim())).toEqual(["위 내용에 동의합니다", "체크 표시"]);
    act(() => boxes()[0].click());
    act(() => boxes()[1].click());
    await settle();
    // 옛 코드: { "동의 여부": "☑" }
    expect(sent()).toEqual({ "동의 여부": "☑ 위 내용에 동의합니다", 확인: "☑" });
  });
});

describe.skipIf(!hasDom)("명부에서 가져온 선택지 값", () => {
  it("같은 선택지를 고르고, 없으면 넣지 않고 알리며, 그 뒤에도 체크가 바뀐다", async () => {
    fields = [field("성별", "□ 남 □ 여", "checkbox", 1), field("구분", "□ 개인 □ 법인", "checkbox", 2)];
    await open();
    await act(async () => { button("명부에서 가져오기").click(); await new Promise((r) => setTimeout(r, 20)); });
    await settle();
    expect(sent()).toEqual({ 성별: "□ 남 ☑ 여" });
    expect(showToast.mock.calls.at(-1)![0]).toContain("넣지 않은 칸: 구분");
    act(() => boxes()[0].click());
    act(() => boxes()[1].click());
    await settle();
    expect(sent()).toEqual({ 성별: "☑ 남 □ 여" });
  });
});
