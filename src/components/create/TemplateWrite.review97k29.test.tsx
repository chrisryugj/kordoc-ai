/** 97차 k29: 서식대로 쓰기가 참고 문서를 일부만 읽고 썼으면(ai_template_write note) 결과 아래에 알린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const NOTE = "참고 문서가 길어 지시와 가까운 부분만 읽고 썼습니다. 빠진 내용이 없는지 원문과 견주세요.";
let note: string | undefined;
vi.mock("../../state/app", () => ({ useApp: () => ({ ai: { configured: true, provider: "openai", is_cloud: false }, toast: () => {} }) }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn(async () => ({ output_path: "/작업/보고_새로쓰기.hwpx", applied: 3, skipped: [], findings: [], redacted: 0, converted: false, ...(note ? { note } : {}) })),
  errorText: String, isAbort: () => false,
}));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => ["/가온/편람.hwpx"]) }));
vi.mock("./session", () => ({ useCreate: () => ({ openInEditor: async () => true }), workingFile: async (name: string) => `/작업/${name}` }));
const { TemplateWrite } = await import("./TemplateWrite");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const press = async (text: string) => {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === text)!;
  await act(async () => b.click());
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
};
const write = async (n?: string) => {
  note = n;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<TemplateWrite path="/서식/보고.hwpx" name="보고.hwpx" />));
  await press("참고 문서 붙이기");
  await press("이 서식대로 쓰기");
};

describe.skipIf(!hasDom)("서식대로 쓰기: 참고 문서를 일부만 읽은 결과", () => {
  it("알림이 오면 결과 아래에 보인다", async () => {
    await write(NOTE);
    expect(document.body.textContent).toContain("3곳을 새로 썼습니다");
    expect(document.body.textContent).toContain(NOTE);
  });

  it("알림이 없으면 보이지 않는다", async () => {
    await write();
    expect(document.body.textContent).toContain("3곳을 새로 썼습니다");
    expect(document.body.textContent).not.toContain("가까운 부분만 읽고");
  });
});
