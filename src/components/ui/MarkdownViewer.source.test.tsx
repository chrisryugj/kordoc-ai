/** 글 보기가 마크다운 표시를 빠뜨리거나 모양을 바꾸던 것: 밑줄·형광 태그가 빠지고, 정렬을 적은 표 칸의 테두리가 없어지고,
 *  언어 이름 없는 코드 블록의 줄이 합쳐지고, 각주 번호를 눌러도 가지 않고, 글에 직접 넣은 그림이 보이지 않았다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const openExternal = vi.fn(async () => {});
vi.mock("../../lib/native", () => ({ openExternal }));
const { MarkdownViewer } = await import("./MarkdownViewer");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

async function show(markdown: string) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<MarkdownViewer markdown={markdown} fillHeight />));
  return document.querySelector(".markdown-body") as HTMLElement;
}

describe.skipIf(!hasDom)("글 보기: 원고의 표시를 그대로", () => {
  it("밑줄·형광·가운데 태그가 남는다", async () => {
    const body = await show("<u>밑줄</u> <mark>형광</mark>\n\n<center>가운데</center>");
    expect(["u", "mark", "center"].map((t) => body.querySelector(t)?.textContent)).toEqual(["밑줄", "형광", "가운데"]);
  });

  it("정렬을 적은 표 칸에도 테두리와 여백이 있다", async () => {
    const body = await show("| 구분 | 금액 |\n| --- | ---: |\n| 대관료 | 1,200 |");
    const [plain, right] = [...body.querySelectorAll("td")];
    expect(right.style.textAlign).toBe("right");
    expect([right.style.padding, right.style.border]).toEqual([plain.style.padding, plain.style.border]);
    expect(right.style.padding).not.toBe("");
  });

  it("언어 이름이 없는 코드 블록도 블록으로, 글 속 코드는 글 속에", async () => {
    const body = await show("글 속 `코드`\n\n```\n첫 줄\n  둘째 줄\n```\n\n```js\nlet a\n```");
    expect([...body.querySelectorAll("pre > code")].map((c) => c.textContent)).toEqual(["첫 줄\n  둘째 줄\n", "let a\n"]);
    expect(body.querySelector("p > code")?.textContent).toBe("코드");
  });

  it("알림 상자 표시는 이름으로 바꾸고 모르는 이름은 그대로 둔다", async () => {
    const body = await show("> [!WARNING]\n> 미끄럼 조심\n\n> [!기타]\n> 글");
    const [known, other] = [...body.querySelectorAll("blockquote")].map((q) => q.textContent?.trim());
    expect(known).toBe("주의\n미끄럼 조심");
    expect(other).toBe("[!기타]\n글");
  });

  it("각주 번호와 되돌아가기를 누르면 그 자리로 가고 브라우저를 열지 않는다", async () => {
    const body = await show("본문[^가]\n\n[^가]: 각주 글");
    const went: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { went.push(this.tagName); };
    for (const sel of ["sup a", ".footnotes a"]) act(() => (body.querySelector(sel) as HTMLElement).click());
    expect(went).toEqual(["LI", "A"]);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("글에 직접 넣은 그림은 보이고, 그림이 아닌 data 주소는 싣지 않는다", async () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const body = await show(`![도표](${png})\n\n![a](data:text/html;base64,PGI+)\n\n<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="b">\n\n[c](${png})`);
    expect([...body.querySelectorAll("img")].map((i) => i.getAttribute("src"))).toEqual([png]);
    expect(body.textContent).toContain("[그림: a]");
    expect(body.querySelector("a")?.getAttribute("href") ?? "").not.toContain("data:");
  });

  it("불러오지 못한 문서 안 그림은 이름을 글로 적는다", async () => {
    const body = await show("![배치도](images/a.png)");
    act(() => { body.querySelector("img")!.dispatchEvent(new Event("error")); });
    expect(body.querySelector("img")).toBeNull();
    expect(body.textContent).toContain("[그림: 배치도]");
  });

  it("문단이 든 목록 항목은 번호 바로 뒤에서 글이 시작하고, 할 일 목록은 점을 찍지 않는다", async () => {
    const body = await show("1. 첫째\n\n   이어서\n\n2. 둘째\n\n글\n\n- [x] 끝남");
    expect([...body.querySelectorAll("li")].every((li) => li.firstChild?.textContent !== "\n")).toBe(true);
    expect(body.querySelector("ul")!.style.listStyleType).toBe("none");
  });
});
