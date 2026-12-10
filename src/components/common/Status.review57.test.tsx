/** 57차 리뷰 L4: 진행 표시(Working) 전체가 aria-live 라 퍼센트·건수가 바뀔 때마다 화면 읽기 프로그램이 읽었다.
 *  알림 자리에는 단계가 바뀔 때(숫자만 다른 글은 같은 단계)만 글을 바꾼다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ toast: () => {} }) }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(), errorText: (e: unknown) => String(e) }));
vi.mock("./file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { Working } = await import("./Status");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

/** 화면 읽기 프로그램이 읽을 글: aria-live 자리(조상 포함)마다 그 안의 글 */
const spoken = () => [...document.querySelectorAll("[aria-live]")].map((e) => e.textContent).join(" | ");

describe.skipIf(!hasDom)("진행 표시 알림", () => {
  it("퍼센트·건수만 바뀌면 다시 읽지 않고, 단계가 바뀔 때만 읽는다", () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const show = (current: number, message: string) => act(() => root!.render(<Working label="변환하는 중" progress={{ current, total: 10, message }} />));
    show(1, "1/10번째 문서 만드는 중");
    const first = spoken();
    expect(first).toContain("번째 문서 만드는 중");
    const seen = new Set([first]);
    for (let i = 2; i <= 9; i++) { show(i, `${i}/10번째 문서 만드는 중`); seen.add(spoken()); }
    expect(seen.size, "건수가 바뀔 때마다 읽는다").toBe(1);
    show(10, "다시 읽어 확인하는 중");
    expect(spoken()).toContain("다시 읽어 확인하는 중");
  });
});
