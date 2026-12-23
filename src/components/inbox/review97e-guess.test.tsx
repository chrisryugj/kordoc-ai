/** 97차 5회: 시행일을 못 읽은 공문의 기한은 넣은 날 기준으로 짐작한 값이다(연도 없는 "1. 5.까지").
 *  화면은 그 사실을 알리지 않아, 늦게 넣은 지난해 공문의 기한이 다음 해로 잡혀도 알 길이 없었다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ toast: vi.fn(), ai: { configured: true }, openDocs: () => {}, startCreate: () => {}, askAbout: () => {}, settings: null }) }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => ({})), errorText: (e: unknown) => String(e), isAbort: () => false }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../workbench/tools/LawResults", () => ({ LawResults: () => null }));
vi.mock("../ui/ConfirmRemove", () => ({ ConfirmRemove: () => null }));
const { InboxRow } = await import("./InboxRow");

const item = (more: object) => ({ id: "a", path: "/가온/공문.pdf", name: "공문.pdf", added_at: "2026-12-21T01:00:00.000Z", status: "todo" as const, title: "자료 제출 요청", sender: "가온부", requests: [{ text: "명단 제출", due: "2027-01-05" }], due: "2027-01-05", ...more });
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const render = async (it: ReturnType<typeof item>) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<table><tbody><InboxRow item={it} open today="2026-12-21" off={new Map() as never} onToggle={() => {}} onUpdate={() => {}} onRemove={() => {}} /></tbody></table>));
};
const note = () => document.querySelector("[data-inbox-guess]")?.textContent;

describe.skipIf(!hasDom)("시행일을 못 읽은 공문의 기한 안내", () => {
  it("시행일이 없고 기한이 있으면 넣은 날 기준이라고 알린다", async () => {
    await render(item({}));
    expect(note()).toBe("시행일을 문서에서 찾지 못해 넣은 날 기준으로 계산했습니다. 연도 없이 적힌 기한이면 연도가 맞는지 확인하세요.");
  });

  it("시행일을 읽었거나 기한이 없으면 알리지 않는다", async () => {
    await render(item({ sent_date: "2026-12-18" }));
    expect(note()).toBeUndefined();
    act(() => root?.unmount());
    await render(item({ requests: [{ text: "협조" }], due: undefined }));
    expect(note()).toBeUndefined();
  });
});
