/** 97차 k26: PDF 작업의 "몇 쪽씩" 숫자 칸은 지우는 순간 1 로 되돌아갔다.
 *  2 를 지우고 10 을 치면 칸이 "1" → "110" 이 되어 10쪽씩이 아니라 110쪽씩 나눴다(쪽이 110 보다 적으면 "파일이 둘 이상 되게 정하세요"로 막힘).
 *  → 치는 동안은 친 글자를 그대로 두고, 1 이상인 수일 때만 값으로 받는다. 칸을 벗어나면 받은 값으로 되돌린다 */
import { hasDom } from "../../test/dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ toast: () => {} }) }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(), errorText: (e: unknown) => String(e) }));
vi.mock("../../lib/native", () => ({ pickFolder: async () => null }));
const { SavePanel } = await import("./SavePanel");
const { EMPTY, NO_SELECTION, addFile } = await import("./model");
type SaveOpts = import("./SavePanel").SaveOpts;

const board = addFile(EMPTY, { name: "가.pdf", source: "/가.pdf", path: "/가.pdf", converted: false, secured: false, sizes: Array(40).fill({ width: 595, height: 842 }) });
let now: SaveOpts;
function Host() {
  const [opts, setOpts] = useState<SaveOpts>({ name: "", outDir: "", pageNumbers: false, watermark: "", useWatermark: false, shrink: false, fitA4: false, split: "every", every: 2, imageFormat: "png", dpi: 150 });
  now = opts;
  return <SavePanel board={board} sel={NO_SELECTION} opts={opts} set={(p) => setOpts((o) => ({ ...o, ...p }))} names={{ all: "가_정리", selected: "가_1쪽", split: "가" }}
    defaultDir="/" configuredDir={false} full busy={false} progress={null} error="" result={null} onSave={() => {}} onCancel={() => {}} />;
}

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const field = () => document.querySelector<HTMLInputElement>('input[aria-label="몇 쪽씩"]')!;
/** 지금 칸의 글 뒤에 한 글자를 더 친다 (Backspace 는 한 글자를 지운다) */
const key = (k: string) => act(() => {
  const input = field();
  // 숫자 칸은 "-" 만 든 글을 빈 값으로 돌려준다: 음수는 한 번에 넣는다
  const next = k === "Backspace" ? input.value.slice(0, -1) : input.value + k;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, next);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const splitLine = () => [...document.querySelectorAll(".kd-pdf-save")].find((b) => b.textContent?.includes("나눠 저장"))?.textContent ?? "";

describe.skipIf(!hasDom)("몇 쪽씩 칸", () => {
  it("지우고 다시 치면 친 수가 된다", () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<Host />));
    expect(field().value).toBe("2");
    key("Backspace");
    // 옛 코드: 지우자마자 "1" 이 되어 이어 친 10 이 110 이 됐다
    expect(field().value).toBe("");
    key("1");
    key("0");
    expect(field().value).toBe("10");
    expect(now.every).toBe(10);
    expect(splitLine()).toContain("파일 4개");
  });

  it("비운 채 칸을 벗어나면 앞서 받은 수로 되돌리고, 0·음수는 받지 않는다", () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<Host />));
    key("Backspace");
    expect(now.every).toBe(2);
    act(() => { field().focus(); field().blur(); });
    expect(field().value).toBe("2");
    key("Backspace");
    key("0");
    expect(now.every).toBe(2);
    key("Backspace");
    key("-3");
    expect(field().value).toBe("-3");
    expect(now.every).toBe(2);
    act(() => { field().focus(); field().blur(); });
    expect(field().value).toBe("2");
  });
});
