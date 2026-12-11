/** 61차 L: 한컴 단축키가 앱 키와 겹쳤다. 맥에서 편집기에 초점이 있으면 ⌘0(앱: 화면 크기 원래대로)이 스타일 10 을 걸었고,
 *  ⌘= · ⌘− 는 편집기 안에서 듣지 않았으며, Ctrl+N 다음 Ctrl 을 쥔 채 S 를 누르면 감추기(Ctrl+N,S)와 저장 요청이 함께 나갔다.
 *  정한 것: 한컴 표의 키는 한컴 뜻대로(Ctrl+0 = 스타일 10, 맥은 Control+0; 겹글쇠 둘째 글쇠는 Ctrl 을 쥐어도 겹글쇠),
 *  표에 없는 Ctrl/⌘ + = · − 와 맥 ⌘0 은 앱 화면 크기 */
import { hasDom } from "../test/dom";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

type Ev = { key: string; code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; repeat?: boolean };
type Keys = {
  resolveKey: (e: Ev, state: { chord: string | null }, mac?: boolean, where?: object) => unknown;
  appZoomKey: (e: Ev, mac?: boolean) => 1 | -1 | 0 | null;
  installHangulKeys: (win: Window) => boolean;
};
const keysUrl = new URL("../../node-sidecar/editor-host/hangul-keys.js", import.meta.url);
const keys = (await import(/* @vite-ignore */ keysUrl.href)) as Keys;
const host = readFileSync(new URL("../../node-sidecar/editor-host/host.js", import.meta.url), "utf-8");

const ev = (code: string, key: string, mods: Partial<Ev> = {}): Ev => ({ code, key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });

describe("한컴 단축키와 앱 화면 크기 키", () => {
  it("맥 ⌘0 은 앱의 원래 크기, 스타일 10 은 Control+0 (Windows Ctrl+0 은 한컴 표대로 스타일 10)", () => {
    expect(keys.resolveKey(ev("Digit0", "0", { metaKey: true }), { chord: null }, true)).toBeNull();
    expect(keys.appZoomKey(ev("Digit0", "0", { metaKey: true }), true)).toBe(0);
    expect(keys.resolveKey(ev("Digit0", "0", { ctrlKey: true }), { chord: null }, true)).toEqual({ commands: ["ext:kordoc-style"], params: { n: 10 } });
    expect(keys.resolveKey(ev("Digit0", "0", { ctrlKey: true }), { chord: null }, false)).toEqual({ commands: ["ext:kordoc-style"], params: { n: 10 } });
    expect(keys.appZoomKey(ev("Digit0", "0", { ctrlKey: true }), false)).toBeNull();
    expect(keys.appZoomKey(ev("Digit0", "0", { ctrlKey: true }), true)).toBeNull();
    // ⌘1~9 스타일은 그대로
    expect(keys.resolveKey(ev("Digit3", "3", { metaKey: true }), { chord: null }, true)).toEqual({ commands: ["ext:kordoc-style"], params: { n: 3 } });
  });

  it("Ctrl/⌘ + = · + · − 는 앱 화면 크기 (한컴 표에 없는 키)", () => {
    expect(keys.appZoomKey(ev("Equal", "=", { metaKey: true }), true)).toBe(1);
    expect(keys.appZoomKey(ev("Minus", "-", { metaKey: true }), true)).toBe(-1);
    expect(keys.appZoomKey(ev("Equal", "=", { ctrlKey: true }), false)).toBe(1);
    expect(keys.appZoomKey(ev("Equal", "+", { ctrlKey: true, shiftKey: true }), false)).toBe(1);
    expect(keys.appZoomKey(ev("NumpadSubtract", "-", { ctrlKey: true }), false)).toBe(-1);
    // 한컴 키·보통 글쇠는 아니다
    expect(keys.appZoomKey(ev("Equal", "=", {}), false)).toBeNull();
    expect(keys.appZoomKey(ev("Minus", "-", { ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(keys.resolveKey(ev("Equal", "=", { ctrlKey: true }), { chord: null }, false)).toBeNull();
  });

  it("중계 페이지는 한컴 키를 앱 키(화면 크기·저장)보다 먼저 건다", () => {
    const at = (s: string) => host.indexOf(s);
    expect(at("installHangulKeys(studio.element.contentWindow)")).toBeGreaterThan(0);
    expect(at("installHangulKeys(studio.element.contentWindow)")).toBeLessThan(at("forwardZoomKey(studio.element.contentWindow)"));
    expect(at("forwardZoomKey(studio.element.contentWindow)")).toBeLessThan(at("forwardSaveKey(studio.element.contentWindow)"));
  });

  it.skipIf(!hasDom)("Ctrl+N 뒤 Ctrl 을 쥔 채 S: 감추기만 하고 저장 요청은 나가지 않는다", () => {
    const ran: string[] = [];
    const defs = new Map<string, { execute: (s: unknown, p?: unknown) => void }>();
    const automation = {
      registerCommand: (d: { id: string; execute: (s: unknown, p?: unknown) => void }) => { defs.set(d.id, d); },
      addMenuItem: () => {},
      execute: (id: string, params?: unknown) => { ran.push(id); defs.get(id)?.execute({ getInputHandler: () => null }, params); return { ok: true }; },
    };
    (window as unknown as { rhwpStudio: unknown }).rhwpStudio = { automation };
    expect(keys.installHangulKeys(window)).toBe(true);
    // 중계 페이지처럼 한컴 키 뒤에 저장 키를 건다
    const save = vi.fn();
    window.addEventListener("keydown", (e) => { if (e.ctrlKey && e.code === "KeyS") save(); }, true);
    const box = document.body.appendChild(document.createElement("textarea"));
    box.setAttribute("aria-label", "문서 편집 입력");
    const press = (code: string, key: string) => box.dispatchEvent(new KeyboardEvent("keydown", { code, key, ctrlKey: true, bubbles: true, cancelable: true }));
    press("KeyN", "n");
    press("KeyS", "s");
    expect(ran).toContain("page:hide");
    expect(save).not.toHaveBeenCalled();
    // 겹글쇠가 아니면 Ctrl+S 는 저장 키로 간다
    press("KeyS", "s");
    expect(save).toHaveBeenCalledTimes(1);
    box.remove();
  });
});
