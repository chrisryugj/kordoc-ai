/** 97차: 여러 파일의 PDF 나누기 "몇 쪽씩" 칸도 PDF 작업과 같은 코드라 지우는 순간 1 로 되돌아갔다(2 를 지우고 10 을 치면 "110").
 *  → 같은 숫자 칸(common/EveryInput)을 쓴다 */
import { hasDom } from "../../test/dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ toast: () => {}, settings: null }) }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(), errorText: (e: unknown) => String(e) }));
vi.mock("../../lib/native", () => ({ pickFolder: async () => null }));
const { PdfSplit } = await import("./TaskOptions");
type BatchOpts = import("./tasks").BatchOpts;

let now = 0;
function Host() {
  const [opts, setOpts] = useState({ pdfSplit: "every", pdfEvery: 2 } as unknown as BatchOpts);
  now = opts.pdfEvery;
  return <PdfSplit opts={opts} set={(p) => setOpts((o) => ({ ...o, ...p }))} />;
}

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const field = () => document.querySelector<HTMLInputElement>('input[aria-label="몇 쪽씩"]')!;
const key = (k: string) => act(() => {
  const input = field();
  const next = k === "Backspace" ? input.value.slice(0, -1) : input.value + k;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, next);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

describe.skipIf(!hasDom)("여러 파일 PDF 나누기의 몇 쪽씩 칸", () => {
  it("지우고 다시 치면 친 수가 된다", () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<Host />));
    expect(field().value).toBe("2");
    key("Backspace");
    expect(field().value).toBe("");
    expect(now).toBe(2);
    key("1");
    key("0");
    expect(field().value).toBe("10");
    expect(now).toBe(10);
  });
});
