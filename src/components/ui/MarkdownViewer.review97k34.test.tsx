/** 97차 k34: 문서 보기의 글 보기(MarkdownViewer)가 문서 글의 바깥 그림을 그대로 그렸다.
 *  받은 문서의 글에 <img src="https://밖/…?id=…"> 나 ![](https://밖/…) 가 있으면 화면에 그 주소의 <img> 가 생기고, 막는 것은 창의 CSP img-src 한 겹뿐이었다
 *  (그림을 불러오면 보낸 쪽이 문서를 연 때와 PC 의 주소를 안다). → 그리기 전에 바깥 주소의 그림은 글로 바꾼다. CSP 는 두 번째 방어로 둔다.
 *  그 밖의 바깥 참조(iframe·link·script·style·form·meta·video·svg)는 전부터 걸러졌는지 함께 본다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const opened = vi.fn(async () => {});
vi.mock("../../lib/native", () => ({ openExternal: opened }));
const { MarkdownViewer } = await import("./MarkdownViewer");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; opened.mockClear(); });

async function show(markdown: string) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<MarkdownViewer markdown={markdown} fillHeight />));
  return document.querySelector(".markdown-body") as HTMLElement;
}

/** 그린 화면에서 스스로 불러오는 주소들 (링크 <a href> 는 눌러야 가므로 따로 본다) */
function loads(body: HTMLElement): string[] {
  const out: string[] = [];
  for (const el of body.querySelectorAll("*")) {
    if (el.tagName === "A") continue;
    for (const name of ["src", "srcset", "href", "xlink:href", "poster", "data", "action", "background", "style"]) {
      const v = el.getAttribute(name);
      if (v && /(?:https?:)?\/\/|url\(/i.test(v)) out.push(`${el.tagName.toLowerCase()}[${name}]=${v}`);
    }
  }
  return out;
}

const OUT = "https://track.example/p.png?doc=1234";

describe.skipIf(!hasDom)("글 보기: 문서 글의 바깥 참조", () => {
  it("바깥 주소의 그림(HTML·마크다운·주소만 적은 꼴·srcset)은 불러오지 않고 글로 보인다", async () => {
    const body = await show([
      "# 안내", "",
      `<img src="${OUT}" alt="로고" width="1" height="1">`, "",
      `![직인](${OUT})`, "",
      `<img src="//track.example/q.png">`, "",
      `<img srcset="${OUT} 2x" alt="큰 그림">`, "",
      `<picture><source srcset="${OUT}"><img src="${OUT}"></picture>`, "",
      "끝 문단",
    ].join("\n"));
    expect(loads(body)).toEqual([]);
    // srcset 만 든 그림은 주소가 걸러져 빈 그림 태그로 남는다(불러오는 것 없음)
    expect(body.querySelectorAll("img[src], img[srcset]").length).toBe(0);
    expect(body.querySelectorAll("[data-outside-image]").length).toBe(4);
    expect(body.textContent).toContain("바깥 그림");
    expect(body.textContent).toContain("track.example");
    expect(body.textContent).toContain("로고");
    expect(body.textContent).toContain("끝 문단");
    expect(body.textContent).not.toMatch(/[—–]/);
  });

  it("문서 안 그림(상대 경로)은 전처럼 그림 태그로 둔다", async () => {
    const body = await show("![그림](images/a.png)");
    expect(body.querySelector("img")?.getAttribute("src")).toBe("images/a.png");
  });

  it("iframe·link·script·style·form·meta·video·object·svg 의 바깥 참조는 화면에 남지 않는다", async () => {
    const body = await show([
      "본문", "",
      `<iframe src="https://track.example/f"></iframe>`,
      `<link rel="stylesheet" href="https://track.example/a.css">`,
      `<script src="https://track.example/a.js"></script>`,
      `<style>p { background: url(https://track.example/bg.png) }</style>`,
      `<p style="background:url(https://track.example/bg2.png)">칠한 문단</p>`,
      `<form action="https://track.example/post"><input name="a"><button>보내기</button></form>`,
      `<meta http-equiv="refresh" content="0;url=https://track.example/go">`,
      `<video src="https://track.example/v.mp4" poster="https://track.example/p.jpg"></video>`,
      `<audio src="https://track.example/a.mp3"></audio>`,
      `<object data="https://track.example/o"></object><embed src="https://track.example/e">`,
      `<svg><image href="https://track.example/s.png" /><use href="https://track.example/u.svg#a" /></svg>`,
      `<table background="https://track.example/t.png"><tr><td background="https://track.example/c.png">칸</td></tr></table>`,
      `<input type="image" src="https://track.example/i.png">`,
      `<body background="https://track.example/b.png">`,
    ].join("\n"));
    expect(loads(body)).toEqual([]);
    for (const tag of ["iframe", "link", "script", "style", "form", "meta", "video", "audio", "object", "embed", "svg", "image", "use"]) expect(body.querySelector(tag), tag).toBeNull();
    expect(body.textContent).toContain("칠한 문단");
  });

  it("링크는 스스로 열리지 않고, 눌러도 글과 주소가 다르면 묻기 전에는 열지 않는다", async () => {
    const body = await show(`[정부24 바로가기](https://track.example/login) 와 <a href="javascript:alert(1)" target="_blank">스크립트</a>`);
    expect(opened).not.toHaveBeenCalled();
    const links = [...body.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://track.example/login", null]);
    expect(links.every((a) => !a.getAttribute("target"))).toBe(true);
    await act(async () => { links[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
    expect(opened).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("기본 브라우저로 아래 주소를 엽니다");
  });
});
