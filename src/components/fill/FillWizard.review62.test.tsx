/** 62차 리뷰 화면: 서식 채우기
 *  H1 화면은 정확히 같은 이름만 묶고 엔진은 띄어쓰기를 지운 이름으로 찾아, "성 명" 값이 앞 줄 "성명" 칸에 들어갔다.
 *     띄어쓰기만 다른 칸은 묶어 "넣지 않음"으로 알리고, 보내는 값에는 칸 목록 자리(places)를 같이 넘긴다
 *  M  다른 칸 이름이 적힌 칸이라 넣지 않은 값(label_cells)을 알린다
 *  H2 "[ ] 책임 [ ] 참여" 꼴 체크 칸을 선택지로 읽어 고른 상자만 바꾼 칸 글 전체를 보낸다
 *  L  Esc 로 닫기를 물으면 초점이 "계속 채우기"로 · 미리보기 칸 이름을 키보드로 눌러 입력 칸으로 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const SVG = vi.hoisted(() => ({ text: "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>" }));
vi.mock("../../lib/kordoc-preview", () => ({
  KordocPreview: class {
    async open() { return { pageCount: 1 }; }
    async render() { return { text: async () => SVG.text }; }
    dispose() {}
  },
}));
vi.mock("../../lib/rhwp", () => ({ b64ToBytes: () => new Uint8Array() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("../../lib/native", () => ({ pickSavePath: async () => null }));
const { FillWizard } = await import("./FillWizard");

// 사망(경위)신고서처럼 사망자 줄 "성명"과 신고인 줄 "성 명"
let schema: { fields: Array<Record<string, unknown>> } & Record<string, unknown> = {
  success: true, fillable: true, confidence: 1, doc_b64: "AA==",
  fields: [
    { label: "성명", value: "", type: "text", empty: true, row: 5, col: 1, table: 0 },
    { label: "성 명", value: "", type: "text", empty: true, row: 13, col: 1, table: 0 },
    { label: "주 소", value: "", type: "text", empty: true, row: 13, col: 6, table: 0 },
  ],
};
const verification = { reparse_ok: true, changed_blocks: 0 };
let fillRes: Record<string, unknown> = { success: true, filled: [], unmatched: [], output_path: "", verification };
const sidecarCall = vi.fn(async (m: string) => (m === "form_schema" ? schema : fillRes));

let root: Root | null = null;
beforeAll(() => { if (hasDom) Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; sidecarCall.mockClear(); });

const open = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(
    <FillWizard file={{ name: "신고서.hwpx", path: "/가온시/신고서.hwpx" } as never} sidecarCall={sidecarCall} outputDir="" saveDir=""
      showToast={() => {}} onClose={() => {}} onOpenFolder={() => {}} />,
  ));
  for (let i = 0; i < 10 && !document.querySelector("[data-kd-field]"); i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const type = (el: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});

describe.skipIf(!hasDom)("62차 H1 띄어쓰기만 다른 칸 이름", () => {
  it("\"성명\"·\"성 명\" 은 묶어 하나로 보이고 입력 칸 없이 넣지 않는다고 알린다", async () => {
    await open();
    expect(document.querySelector('[data-kd-field="성명"]')).toBeNull();
    expect(document.querySelector('[data-kd-field="성 명"]')).toBeNull();
    const group = document.querySelector('[data-kd-clash="성명|성 명"]');
    expect(group?.textContent).toContain("넣지 않음");
    expect(group?.textContent).toContain("띄어쓰기");
    expect(document.body.textContent).toContain("입력 항목 2개");
  });

  it("보내는 값에 칸 목록 자리(표·행·열)를 같이 넘기고, 다른 줄이라 넣지 않은 값은 알리며 \"다시 읽어 확인함\"을 붙이지 않는다", async () => {
    fillRes = { success: true, filled: [], unmatched: [], output_path: "", verification, misplaced: ["주 소"] };
    await open();
    type(document.querySelector<HTMLInputElement>('input[data-kd-field="주 소"]')!, "가온시 중앙로 1");
    await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
    const call = sidecarCall.mock.calls.find((c) => c[0] === "form_fill") as unknown as [string, Record<string, unknown>];
    expect(call[1].values).toEqual({ "주 소": "가온시 중앙로 1" });
    expect(call[1].places).toEqual({ "주 소": [{ row: 13, col: 6, table: 0 }] });
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("다시 읽어 확인함");
    expect(text).toContain("칸 목록과 다른 줄의 칸에 들어가려 해 넣지 않았습니다: 주 소");
  });
});

describe.skipIf(!hasDom)("62차 M 넣을 칸에 다른 칸 이름", () => {
  it("다른 칸 이름이 적힌 칸이라 넣지 않은 값을 알리고 \"다시 읽어 확인함\"을 붙이지 않는다", async () => {
    fillRes = { success: true, filled: [], unmatched: [], output_path: "", verification, label_cells: [{ key: "주 소", label: "국적" }] };
    await open();
    type(document.querySelector<HTMLInputElement>('input[data-kd-field="주 소"]')!, "가온시 중앙로 1");
    await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("다시 읽어 확인함");
    expect(text).toContain("넣을 칸에 다른 칸 이름이나 고르기 표지가 적혀 있어 넣지 않았습니다");
    expect(text).toContain("주 소 → \"국적\" 칸");
  });
});

describe.skipIf(!hasDom)("같은 이름의 빈칸이 더 있을 때", () => {
  it("앞 칸에만 넣고 나머지는 비워 둔 이름을 알린다", async () => {
    fillRes = { success: true, filled: [], unmatched: [], output_path: "", verification, same_left: ["주 소"] };
    await open();
    type(document.querySelector<HTMLInputElement>('input[data-kd-field="주 소"]')!, "가온시 중앙로 1");
    await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
    expect(document.body.textContent).toContain("같은 이름의 빈칸이 더 있어 앞 칸에만 넣었습니다: 주 소.");
  });
});

describe.skipIf(!hasDom)("62차 L 저장 안 한 값이 있을 때 Esc 로 닫기", () => {
  it("묻는 줄이 뜨면 초점이 \"계속 채우기\"로 가고(Esc 뒤 Enter 로 값이 사라지지 않게), 누르면 입력 칸으로 돌아온다", async () => {
    // 대화상자 키(useDialogKeys)는 보이는 상자만 키를 받는다: jsdom 은 자리를 그리지 않아 보이는 것으로 둔다
    const rects = vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    await open();
    const input = document.querySelector<HTMLInputElement>('input[data-kd-field="주 소"]')!;
    act(() => input.focus());
    type(input, "가온시");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    // 옛 코드: 초점이 입력 칸에 남았다
    expect(document.activeElement?.textContent).toBe("계속 채우기");
    const keep = [...document.querySelectorAll("button")].find((b) => b.textContent === "계속 채우기")!;
    await act(async () => { keep.click(); await new Promise((r) => setTimeout(r, 50)); });
    expect(document.activeElement).toBe(input);
    rects.mockRestore();
  });
});

describe.skipIf(!hasDom)("62차 L 미리보기 칸 이름을 키보드로", () => {
  it("입력 칸이 있는 칸 이름마다 한 글자만 Tab 차례에 두고, Enter 로 그 입력 칸에 간다", async () => {
    SVG.text = `<svg xmlns="http://www.w3.org/2000/svg"><text x="10" y="20" font-size="10" textLength="18">주소</text><text x="10" y="40" font-size="10" textLength="18">주소</text></svg>`;
    schema = { ...schema, fields: [{ label: "주소", value: "", type: "text", empty: true, row: 1, col: 0, table: 0 }] };
    await open();
    for (let i = 0; i < 10 && !document.querySelector("text[data-kd-label]"); i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const stops = [...document.querySelectorAll<SVGTextElement>('text[data-kd-label][tabindex="0"]')];
    // 옛 코드: 칸 이름 글자에 Tab 차례가 없었다
    expect(stops.length).toBe(1);
    expect(stops[0].getAttribute("role")).toBe("button");
    act(() => stops[0].focus());
    await act(async () => { stops[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(document.activeElement).toBe(document.querySelector('input[data-kd-field="주소"]'));
    SVG.text = "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>";
  });
});

describe.skipIf(!hasDom)("62차 H2 \"[ ] 책임 [ ] 참여\" 꼴 체크 칸", () => {
  it("선택지마다 체크를 두고, 고른 상자만 [√] 로 바꾼 칸 글 전체를 보낸다(\"☑\" 하나가 아니라)", async () => {
    schema = { ...schema, fields: [
      { label: "정기안전점검", value: "[ ] 책임 [ ] 참여", type: "checkbox", empty: false, row: 29, col: 2, table: 0 },
      { label: "심사결과", value: "[ ] 적합", type: "checkbox", empty: false, row: 8, col: 0, table: 0 },
    ] };
    fillRes = { success: true, filled: [], unmatched: [], output_path: "", verification };
    await open();
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((b) => b.closest("label")?.textContent?.trim())).toEqual(["책임", "참여", "적합"]);
    act(() => boxes[1].click());
    act(() => boxes[2].click());
    await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
    const call = sidecarCall.mock.calls.find((c) => c[0] === "form_fill") as unknown as [string, Record<string, unknown>];
    expect(call[1].values).toEqual({ 정기안전점검: "[ ] 책임 [√] 참여", 심사결과: "[√] 적합" });
  });
});
