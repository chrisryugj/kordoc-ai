/** 59차 M7: 완전 종료가 긴 작업 대부분(명부 여러 장·서식 맞추기·비교·기관 문서 넣기·모델 받기 …)을 묻지 않고 끊었다.
 *  useTask 가 도는 동안 이름을 적어 두고, 본창 공용 물음이 그 이름을 상자에 적어 묻는다 */
import { hasDom } from "../test/dom";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { useTask } from "./useTask";
import { useWorkQuitGuard } from "./useWorkQuitGuard";
import { canQuit, markWork } from "../lib/quit";

let finish: () => void = () => {};
function Harness({ name }: { name?: string | false }) {
  const task = useTask<void>({ name });
  const dialog = useWorkQuitGuard();
  useEffect(() => { void task.run(() => new Promise<void>((r) => { finish = r; })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <>{dialog}</>;
}

let root: Root | null = null;
afterEach(async () => { await act(async () => { finish(); }); act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label);

describe.skipIf(!hasDom)("59차: 도는 일이 있으면 완전 종료 전에 묻는다", () => {
  it("일 이름을 상자에 적고, 취소하면 끄지 않는다. 일이 끝나면 묻지 않는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<Harness name="명부 여러 장 만들기" />));
    let answer: boolean | undefined;
    await act(async () => { void canQuit().then((ok) => { answer = ok; }); });
    expect(document.body.textContent).toContain("명부 여러 장 만들기");
    await act(async () => { button("취소")!.click(); });
    expect(answer).toBe(false);
    await act(async () => { finish(); });
    expect(await canQuit()).toBe(true);
  });

  it("멈추고 끄기를 고르면 끈다. 화면 밖 일(모델 받기)도 이름이 나온다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<Harness name={false} />));
    const unmark = markWork("AI 모델 받기");
    let answer: boolean | undefined;
    await act(async () => { void canQuit().then((ok) => { answer = ok; }); });
    expect(document.body.textContent).toContain("AI 모델 받기");
    await act(async () => { button("멈추고 끄기")!.click(); });
    expect(answer).toBe(true);
    unmark();
  });
});
