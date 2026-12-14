/** 65차 리뷰 화면: 서식 채우기
 *  상자가 하나뿐인 "□ 위 내용에 동의합니다" 칸에 "☑" 만 보내 동의 문구가 지워졌다 → 고른 상자만 바꾼 칸 글 전체를 보낸다
 *  창을 연 사이 바깥에서 사람 구분을 맞바꾼 양식에 그대로 저장해 값이 다른 사람 줄에 들어갔다 → 저장 전에 묻는다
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

describe.skipIf(!hasDom)("창을 연 사이 바깥에서 바뀐 양식", () => {
  it("저장하기 전에 묻고, 칸을 다시 확인해도 넣은 값이 남으며, 바뀐 양식의 지문으로 저장한다", async () => {
    // 신청인·대리인 구분만 맞바꾼 양식: 이름이 같은 칸의 줄이 바뀐다
    let now = "a";
    const list = { a: [field("성명", "", "text", 1), field("연락처", "", "text", 1)], b: [field("성명", "", "text", 2), field("연락처", "", "text", 2)] } as Record<string, ReturnType<typeof field>[]>;
    const before = { ...answers };
    answers.form_schema = () => ({ success: true, fillable: true, confidence: 1, doc_b64: "AA==", fields: list[now], stamp: now });
    const impl = sidecarCall.getMockImplementation()!;
    sidecarCall.mockImplementation(async (m, p) => {
      if (m === "form_fill" && p?.expect_stamp && p.expect_stamp !== now) throw new Error("채우기 창을 연 뒤 다른 프로그램에서 고쳐 저장한 양식입니다. 칸을 다시 확인한 뒤 저장하세요.");
      return impl(m, p);
    });
    await open();
    const input = () => document.querySelector<HTMLInputElement>('input[data-kd-field="성명"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), "박누리");
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    now = "b";
    const press = (text: string) => act(async () => { button(text).click(); await new Promise((r) => setTimeout(r, 50)); });
    const saves = () => sidecarCall.mock.calls.filter((c) => c[0] === "form_fill" && c[1]!.output_path).map((c) => c[1]!);
    await press("HWPX 저장");
    expect(document.body.textContent).toContain("양식 파일이 바뀌었습니다");
    expect(saves()).toHaveLength(1);
    await press("칸 다시 확인");
    // 넣은 값은 그대로, 아직 저장하지 않았다
    expect(input().value).toBe("박누리");
    expect(saves()).toHaveLength(1);
    await press("HWPX 저장");
    expect(saves().at(-1)).toMatchObject({ expect_stamp: "b", values: { 성명: "박누리" }, places: { 성명: [{ row: 2, col: 0, table: 0 }] } });
    expect(showToast.mock.calls.at(-1)![0]).toContain("저장했습니다");
    // 또 바뀌었는데 "그대로 저장"을 고르면 지문 없이 저장한다
    now = "a";
    await press("HWPX 저장");
    await press("그대로 저장");
    expect(saves().at(-1)!.expect_stamp).toBeUndefined();
    Object.assign(answers, before);
    sidecarCall.mockImplementation(impl);
  });

  it("칸을 다시 읽는 사이 넣은 값도 남고, 바뀐 양식에 없는 칸의 값은 보내지 않고 알린다", async () => {
    let now = "a";
    const list = { a: [field("성명", "", "text", 1), field("연락처", "", "text", 1), field("비고", "", "text", 2)], b: [field("신청인 성명", "", "text", 1), field("연락처", "", "text", 1), field("비고", "", "text", 2)] } as Record<string, ReturnType<typeof field>[]>;
    const before = { ...answers };
    let reread: Promise<void> | null = null;
    answers.form_schema = () => ({ success: true, fillable: true, confidence: 1, doc_b64: "AA==", fields: list[now], stamp: now });
    const impl = sidecarCall.getMockImplementation()!;
    sidecarCall.mockImplementation(async (m, p) => {
      if (m === "form_fill" && p?.expect_stamp && p.expect_stamp !== now) throw new Error("채우기 창을 연 뒤 다른 프로그램에서 고쳐 저장한 양식입니다. 칸을 다시 확인한 뒤 저장하세요.");
      if (m === "form_schema") await reread;
      return impl(m, p);
    });
    await open();
    const type = (label: string, v: string) => act(() => {
      const el = document.querySelector<HTMLInputElement>(`input[data-kd-field="${label}"]`)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    type("성명", "박누리");
    type("연락처", "010-5555-6666");
    now = "b";
    let go = () => {};
    reread = new Promise((r) => { go = r; });
    const press = (text: string) => act(async () => { button(text).click(); await new Promise((r) => setTimeout(r, 50)); });
    await press("HWPX 저장");
    await press("칸 다시 확인");
    type("비고", "읽는 사이 넣은 글");
    await act(async () => { go(); await new Promise((r) => setTimeout(r, 50)); });
    expect(showToast.mock.calls.at(-1)![0]).toContain("바뀐 양식에 없는 칸이라 넣지 않는 값: 성명");
    await press("HWPX 저장");
    // "성명" 값을 그대로 보내면 엔진이 이름 앞부분이 같은 다른 칸을 찾아 넣을 수 있다
    expect(sidecarCall.mock.calls.filter((c) => c[0] === "form_fill" && c[1]!.output_path).at(-1)![1]).toMatchObject({ expect_stamp: "b" });
    expect(sent()).toEqual({ 연락처: "010-5555-6666", 비고: "읽는 사이 넣은 글" });
    Object.assign(answers, before);
    sidecarCall.mockImplementation(impl);
  });
});
