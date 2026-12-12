/** 63차 의심: 화면 오류 안내(ErrorBoundary)가 자바스크립트 영어 원문("Cannot read properties of undefined …")을 앞에 보였다.
 *  영어 원문은 "관리자에게 전할 오류 내용"으로 접어 두고, 앱이 낸 한국어 문장만 그대로 보인다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const Boom = ({ msg }: { msg: string }) => { throw new Error(msg); };

describe.skipIf(!hasDom)("화면 오류 안내", () => {
  it.each([
    ["Cannot read properties of undefined (reading 'map')", false],
    ["설정을 읽지 못했습니다. 앱을 다시 켜세요.", true],
  ])("%s", async (msg, shown) => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<ErrorBoundary><Boom msg={msg} /></ErrorBoundary>));
    err.mockRestore();
    const alert = document.querySelector("[role=alert]")!;
    const outside = [...alert.children].filter((c) => c.tagName !== "DETAILS").map((c) => c.textContent).join(" ");
    expect(outside.includes(msg)).toBe(shown);
    expect(alert.querySelector("details pre")?.textContent).toBe(msg);
  });
});
