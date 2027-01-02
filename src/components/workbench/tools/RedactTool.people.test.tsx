/** 가릴 것에서 이름·주소·생년월일·차량번호를 고른 대로 쓰임 단추와 안내 문장이 바뀌고, 고른 항목이 엔진에 그대로 간다 */
import { hasDom } from "../../../test/dom";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const X = "/가온시/명단.hwpx";
const sent: string[][] = [];
vi.mock("../../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string, p: Record<string, unknown>) => {
    if (m === "doc_info") return { path: p.path, name: String(p.path).split("/").pop(), format: "hwpx", size: 10, mtime_ms: 1, page_count: 1, warnings: [], encrypted: false, has_layout: true };
    if (m === "scan_paths") return { files: [], skipped: 0 };
    if (m === "get_settings") return { org: { name: "가온시", person: "김가온" }, convert: { output_dir: "", ocr: "auto" }, privacy: { offline: false }, ai: { local: { base_url: "" } } };
    if (m === "ai_status") return { configured: false };
    if (m === "redact") sent.push(p.rules as string[]);
    if (m === "redact") return { total: 3, hits: [{ rule: "phone", count: 3, samples: ["010-●●●●-1234"] }], residual: 0, kept: 0 };
    if (m === "convert") return { content: "본문" };
    return {};
  }),
  callRaw: vi.fn(async () => ({})),
  errorText: (e: unknown) => String(e), isEngineDead: () => false, isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError", onNotify: () => () => {},
  invokeCmd: vi.fn(async () => null), listenEvent: () => () => {},
}));
vi.mock("../../../lib/native", () => ({ notifySystem: vi.fn(), pickFiles: vi.fn(async () => []), pickFolder: vi.fn(), pickSavePath: vi.fn() }));
vi.mock("../../../hooks/useSidecar", () => ({ useSidecar: () => ({ status: "ready", errorMessage: "", restart: () => {} }) }));
vi.mock("../DocViewer", () => ({ DocViewer: () => null }));
const { AppProvider, useApp } = await import("../../../state/app");
const { DocWorkspace } = await import("../DocWorkspace");

let root: Root | null = null;
const toast = vi.fn();
let app: ReturnType<typeof useApp>;
function Screen() {
  app = useApp();
  return <>{app.docs.map((d) => <DocWorkspace key={d.path} doc={d} active={app.screen === "workbench" && d.path === app.activePath} hidden={d.path !== app.activePath} live />)}</>;
}
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;

beforeEach(async () => {
  sent.length = 0;
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo = (() => {}) as never;
  Element.prototype.scrollIntoView = (() => {}) as never;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<StrictMode><AppProvider toast={toast}><Screen /></AppProvider></StrictMode>));
  await settle();
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const pressed = (text: string) => button(text).getAttribute("aria-pressed");
const box = (text: string) => [...document.querySelectorAll("label")].find((l) => l.textContent?.trim() === text)!.querySelector("input")!;
const click = async (el: HTMLElement) => { await act(async () => el.click()); await settle(); };

describe.skipIf(!hasDom)("가릴 것 고르기", () => {
  it("공개본이 기본이고, 번호만·하나씩 끄기에 맞춰 안내가 바뀐다", async () => {
    await act(async () => app.openDocs([X], { tool: "redact" }));
    await settle();
    expect([pressed("정보공개 공개본"), pressed("번호만 가리기")]).toEqual(["true", "false"]);
    expect(document.body.textContent).toContain("번호와 함께 이름·주소·생년월일·차량번호도 가립니다. 이름·주소는 다 찾지 못하거나");
    expect(document.body.textContent).not.toContain("가리지 않습니다. 정보공개 청구");

    await click(button("번호만 가리기"));
    expect([pressed("정보공개 공개본"), pressed("번호만 가리기")]).toEqual(["false", "true"]);
    expect(document.body.textContent).toContain("이름·주소·생년월일·차량번호는 가리지 않습니다.");
    expect(document.body.textContent).not.toContain("이름·주소는 다 찾지 못하거나");

    await click(button("정보공개 공개본"));
    await click(box("생년월일"));
    expect([pressed("정보공개 공개본"), pressed("번호만 가리기")]).toEqual(["false", "false"]);
    expect(document.body.textContent).toContain("생년월일은 가리지 않습니다.");
    expect(document.body.textContent).not.toContain("번호와 함께");
    expect(document.body.textContent).toContain("이름·주소는 다 찾지 못하거나");
    await click(button("미리 찾아보기"));
    const rules = sent[sent.length - 1];
    expect(rules).toContain("vehicle");
    expect(rules).not.toContain("birth");
  });
});
