/** 66차: 접수함 "할 일" 보기에서 끝냄 칸을 누르면 줄이 사라지며 초점이 본문으로 빠졌다 → 그 자리에 온 줄로 */
import { focusName, hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = {
  ready: true, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {}, toast: vi.fn(),
  ai: { configured: true }, startCreate: () => {}, openDocs: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const item = (i: number) => ({
  id: `id${i}`, path: `/가온/${i}.hwpx`, name: `${i}.hwpx`, added_at: "2026-12-01T00:00:00Z", status: "todo",
  sender: "가온도", title: `공문 ${i}`, requests: [{ text: "자료 제출", due: "2099-12-20" }], due: "2099-12-20",
});
const listed = vi.hoisted(() => ({ items: [] as Array<Record<string, unknown>>, holidays: [] }));
listed.items.push(item(1), item(2), item(3));
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string, p: Record<string, unknown>) => {
    if (m === "inbox_list") return listed;
    if (m === "inbox_update") return { ...listed.items.find((x) => x.id === p.id), status: p.status };
    if (m === "inbox_remove") return true;
    return {};
  }),
  errorText: (e: unknown) => String(e), isAbort: () => false,
}));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []) }));
vi.mock("../../lib/quit", () => ({ markWork: () => () => {} }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../workbench/tools/LawResults", () => ({ LawResults: () => null }));
const { InboxScreen } = await import("./InboxScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });

describe.skipIf(!hasDom)("접수함 줄이 빠진 뒤 초점", () => {
it("끝냄 칸을 누르면 그 자리에 온 줄로 초점", async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<InboxScreen active />));
  await settle();
  const box = document.querySelector<HTMLInputElement>('input[aria-label="공문 2 끝냄"]')!;
  act(() => box.focus());
  expect(focusName()).toBe("공문 2 끝냄");
  await act(async () => box.click());
  await settle();
  expect(document.querySelectorAll("tr.kd-inbox-row").length).toBe(2);
  expect(document.activeElement?.classList.contains("kd-inbox-toggle")).toBe(true);
  expect(document.activeElement?.closest("tr")?.textContent).toContain("공문 3");
});
});
