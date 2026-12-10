/** 54차 리뷰 INBOX-BROKEN: 받은 공문 목록 파일(inbox.json)이 깨져 옆으로 옮기고 새 목록으로 시작했으면 접수함이 옮긴 파일과 되살리는 방법을 알린다
 *  (예전에는 빈 목록만 보여 받은 공문·상태·메모가 말없이 사라진 것으로 보였다) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { ready: true, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {}, toast: vi.fn() };
vi.mock("../../state/app", () => ({ useApp: () => app }));
let listed: Record<string, unknown> = { items: [] };
const rpc = vi.fn(async (method: string) => (method === "inbox_list" ? listed : method === "inbox_dismiss_broken" ? true : {}));
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e) }));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []) }));
// 줄 내용은 이 시험과 상관없다
vi.mock("./InboxRow", () => ({ InboxRow: () => null }));
const { InboxScreen } = await import("./InboxScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; rpc.mockClear(); });
const render = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<InboxScreen active />));
  return document.body.textContent ?? "";
};

describe.skipIf(!hasDom)("깨진 받은 공문 목록 안내", () => {
  it("옮긴 파일·틀린 곳과 되살리는 방법을 보이고, 안내 닫기는 엔진에 알린 뒤 안내를 지운다", async () => {
    listed = { items: [], broken: { file: "/가온/inbox.json.broken-1796872162753", at: "3번째 줄 5번째 칸 근처" } };
    const text = await render();
    expect(text).toContain("받은 공문 목록 파일이 깨져 새 목록으로 시작했습니다(3번째 줄 5번째 칸 근처).");
    expect(text).toContain("/가온/inbox.json.broken-1796872162753");
    expect(text).toMatch(/되살리려면 .*inbox\.json 으로 바꿔 .*앱을 다시 켜세요/);
    expect(text).not.toMatch(/[—–]/);
    const close = [...document.querySelectorAll("button")].find((b) => b.textContent === "안내 닫기")!;
    await act(async () => { close.click(); });
    expect(rpc).toHaveBeenCalledWith("inbox_dismiss_broken", {});
    expect(document.body.textContent).not.toContain("목록 파일이 깨져");
  });

  it("빈 파일이면 되살릴 내용이 없다고, 다시 넣으라고 알린다", async () => {
    listed = { items: [], broken: { file: "/가온/inbox.json.broken-1", empty: true } };
    const text = await render();
    expect(text).toContain("받은 공문 목록 파일이 비어 있어 새 목록으로 시작했습니다. 되살릴 내용이 없으니 받은 공문을 다시 넣으세요.");
    expect(text).not.toContain("되살리려면");
  });

  it("표지가 없으면 안내도 없다", async () => {
    listed = { items: [] };
    expect(await render()).not.toContain("목록 파일이");
  });
});
