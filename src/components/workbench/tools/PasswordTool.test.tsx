/** 문서 암호 도구: 조건에 맞고 두 번 같게 넣은 암호로만 저장하고, 저장한 뒤 칸을 비운다 */
import { hasDom } from "../../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls: Array<[string, Record<string, unknown>]> = [];
const opened: unknown[][] = [], toasts: string[][] = [];
const app = { screen: "workbench", activePath: "/가온/계획.hwp", openDocs: (...a: unknown[]) => { opened.push(a); }, toast: (...a: string[]) => { toasts.push(a); } };
let fail = "", hold: Promise<void> | undefined;
vi.mock("../../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string, p: Record<string, unknown>) => {
    calls.push([m, p]);
    await hold;
    if (fail) throw new Error(fail);
    return { output_path: m === "lock_doc" ? "/가온/계획_암호.hwpx" : "/가온/계획_암호해제.hwpx", warnings: ["HWPX로 저장했습니다."] };
  }),
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)), isAbort: () => false,
}));
vi.mock("../../../state/app", () => ({ useApp: () => app }));
vi.mock("../../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { PasswordTool } = await import("./PasswordTool");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; calls.length = opened.length = toasts.length = 0; fail = ""; hold = undefined; app.activePath = "/가온/계획.hwp"; });
const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const show = async (encrypted: boolean) => {
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<PasswordTool doc={{ path: "/가온/계획.hwp", name: "계획.hwp", ...(encrypted ? { password: "Gj-2027" } : {}) } as never} info={{ format: "hwp", encrypted } as never} />));
};
const boxes = () => [...document.querySelectorAll("input")];
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(name))!;
const type = async (i: number, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(boxes()[i], value);
  boxes()[i].dispatchEvent(new window.Event("input", { bubbles: true }));
});

describe.skipIf(!hasDom)("문서 암호", () => {
  it("암호가 짧거나 한글이거나 확인과 다르면 저장할 수 없고 까닭을 보인다", async () => {
    await show(false);
    for (const [pw, again, says] of [["1234", "1234", "5~44자"], ["대외비문서", "대외비문서", "한글은 쓸 수 없습니다"], ["Gj-2027", "Gj-2028", "두 암호가 다릅니다"]]) {
      await type(0, pw); await type(1, again);
      expect(button("암호 걸어 저장").disabled).toBe(true);
      expect(document.body.textContent).toContain(says);
    }
    // 확인 칸을 치는 도중(앞부분이 같음)에는 다르다고 하지 않는다
    await type(1, "Gj-2");
    expect(document.body.textContent).not.toContain("두 암호가 다릅니다");
  });

  it("저장하면 사본과 원본에 암호가 없다는 것을 알리고 칸을 비운다", async () => {
    await show(false);
    await type(0, "Gj-2027"); await type(1, "Gj-2027");
    await act(async () => button("암호 걸어 저장").click());
    await flush();
    expect(calls).toEqual([["lock_doc", { path: "/가온/계획.hwp", password: "Gj-2027" }]]);
    for (const t of ["계획_암호.hwpx", "HWPX로 저장했습니다.", "원본에는 암호가 없습니다"]) expect(document.body.textContent).toContain(t);
    expect(boxes().map((b) => b.value)).toEqual(["", ""]);
  });

  it("암호 문서는 넣어 둔 암호로 풀어 사본을 연다. 그사이 다른 문서로 갔으면 알리기만 한다", async () => {
    await show(true);
    await act(async () => button("암호를 푼 사본 열기").click());
    await flush();
    expect(calls).toEqual([["unlock_doc", { path: "/가온/계획.hwp", password: "Gj-2027" }]]);
    expect(opened).toEqual([[["/가온/계획_암호해제.hwpx"], { copyOf: { path: "/가온/계획.hwp", what: "암호를 푼 사본" } }]]);
    let go = () => {};
    hold = new Promise<void>((r) => { go = r; });
    await act(async () => button("암호를 푼 사본 열기").click());
    app.activePath = "/가온/다른 문서.hwpx";
    await show(true);
    go(); await flush();
    expect(opened).toHaveLength(1);
    expect(toasts).toHaveLength(2);
  });

  it("풀지 못하면 까닭을 알린다", async () => {
    fail = "암호가 맞지 않습니다. 다시 확인하세요.";
    await show(true);
    await act(async () => button("암호를 푼 사본 열기").click());
    await flush();
    expect(toasts).toEqual([[fail, "error"]]);
    expect(opened).toEqual([]);
  });
});
