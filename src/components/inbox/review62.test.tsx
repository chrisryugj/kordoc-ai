/** 62차 리뷰 M4: 접수함 목록이 모든 줄을 그리고(3,000줄 요소 7만 8천 개), 끝냄 하나를 바꿔도 모든 줄을 다시 그렸다
 *  → 한 번에 100줄 + "더 보기", 줄은 memo (받은 값이 같으면 다시 그리지 않음). 키보드로 더 보기를 누르면 새로 보인 첫 줄로 초점 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = {
  ready: true, registerDrop: () => () => {}, dragTarget: null, setBadge: () => {}, toast: vi.fn(),
  ai: { configured: true }, startCreate: () => {}, openDocs: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const listed = vi.hoisted(() => ({ items: [] as unknown[] }));
const rpc = vi.fn(async (method: string, p: Record<string, unknown>) => {
  if (method === "inbox_list") return listed;
  if (method === "inbox_update") return { ...(listed.items as Array<{ id: string }>).find((x) => x.id === p.id), status: p.status };
  return {};
});
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), isAbort: () => false }));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []) }));
vi.mock("../../lib/quit", () => ({ markWork: () => () => {} }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../workbench/tools/LawResults", () => ({ LawResults: () => null }));
vi.mock("../ui/ConfirmRemove", () => ({ ConfirmRemove: () => null }));
// 줄을 그릴 때마다 한 번 부르는 배지 셈으로 다시 그린 줄 수를 센다
const badge = vi.hoisted(() => ({ calls: 0 }));
vi.mock("./dday", async (orig) => {
  const m = await orig<typeof import("./dday")>();
  return { ...m, dueBadge: (...a: Parameters<typeof m.dueBadge>) => { badge.calls++; return m.dueBadge(...a); } };
});
const { InboxScreen } = await import("./InboxScreen");

const item = (i: number) => ({
  id: `id${i}`, path: `/가온/받은공문/${i}.hwpx`, name: `${i}.hwpx`, added_at: "2026-12-01T00:00:00Z", status: "todo",
  sender: "가온도 체육진흥과", doc_number: `체육진흥과-${i}`, title: `공문 ${i}`,
  requests: [{ text: "참가 신청서 제출", due: "2099-12-20" }, { text: "운영 요원 추천" }], due: "2099-12-20",
});

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const render = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const t0 = performance.now();
  await act(async () => root!.render(<InboxScreen active />));
  return performance.now() - t0;
};
const rows = () => document.querySelectorAll("tr.kd-inbox-row");

describe.skipIf(!hasDom)("접수함 3,000줄", () => {
  it("처음에는 100줄만 그리고 몇 건 가운데 몇 건인지 알린다", async () => {
    listed.items = Array.from({ length: 3000 }, (_, i) => item(i));
    const ms = await render();
    const elements = document.body.querySelectorAll("*").length;
    process.stderr.write(`3,000줄 접수함 첫 그리기 ${ms.toFixed(0)}ms, 요소 ${elements}개, 줄 ${rows().length}개\n`);
    expect(rows().length).toBe(100);
    expect(document.body.textContent).toContain("3,000건 가운데 100건");
    expect(elements).toBeLessThan(5000);
  });

  it("더 보기는 100줄을 더 그리고 새로 보인 첫 줄 제목 단추로 초점을 옮긴다", async () => {
    listed.items = Array.from({ length: 250 }, (_, i) => item(i));
    await render();
    const more = [...document.querySelectorAll("button")].find((b) => b.textContent === "100건 더 보기")!;
    more.focus();
    await act(async () => { more.click(); await new Promise((r) => requestAnimationFrame(() => r(null))); });
    expect(rows().length).toBe(200);
    expect(document.activeElement?.textContent).toBe("공문 100");
    const last = [...document.querySelectorAll("button")].find((b) => b.textContent === "50건 더 보기")!;
    await act(async () => { last.click(); });
    expect(rows().length).toBe(250);
    expect(document.body.textContent).not.toContain("더 보기");
  });

  it("끝냄 하나를 바꾸면 그 줄만 다시 그린다", async () => {
    listed.items = Array.from({ length: 300 }, (_, i) => item(i));
    await render();
    badge.calls = 0;
    const box = document.querySelector<HTMLInputElement>('input[aria-label="공문 5 끝냄"]')!;
    await act(async () => { box.click(); await new Promise((r) => setTimeout(r, 0)); });
    process.stderr.write(`끝냄 하나 바꾼 뒤 다시 그린 줄 ${badge.calls}개\n`);
    expect(badge.calls).toBeLessThan(5);
    expect(rpc).toHaveBeenCalledWith("inbox_update", { id: "id5", status: "done" });
  });
});
