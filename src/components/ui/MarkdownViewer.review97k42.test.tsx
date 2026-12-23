/** 97차 k42: 글 보기의 바깥 그림 거르기(97차 k34)가 주소 첫머리를 글자("http(s)://"·"//")로만 보아, 브라우저가 같은 바깥 주소로 푸는
 *  다른 꼴이 그대로 그림 태그가 됐다: 빗금 없는 "https:host/…"·빗금 하나 "https:/host/…"·역빗금 "https:\\host\…"·"\\host\…"·"/\host/…",
 *  주소 안에 낀 탭·줄바꿈("ht⏎tps://…"), 앞에 붙은 제어 글자. 주소 풀이(WHATWG URL)는 탭·줄바꿈을 빼고 역빗금을 빗금으로 본다.
 *  꼴마다 하나씩 넣어 화면에 바깥으로 요청을 낼 요소가 남는지 본다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/native", () => ({ openExternal: vi.fn(async () => {}) }));
const { MarkdownViewer } = await import("./MarkdownViewer");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

async function show(markdown: string) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<MarkdownViewer markdown={markdown} fillHeight />));
  return document.querySelector(".markdown-body") as HTMLElement;
}

/** 스스로 주소를 불러오는 속성 (링크 <a href> 는 눌러야 가고, 누르면 실제 주소를 보이고 묻는다) */
const LOADING = ["src", "srcset", "imagesrcset", "href", "xlink:href", "poster", "data", "action", "formaction", "background", "style", "ping", "content", "lowsrc", "dynsrc", "manifest", "code", "codebase", "archive", "icon"];

/** 그린 화면에 남은, 스스로 불러올 수 있는 것들. 문서 안 그림(빗금·쌍점으로 시작하지 않는 상대 경로)은 뺀다 */
function loads(body: HTMLElement): string[] {
  const out: string[] = [];
  for (const el of body.querySelectorAll("*")) {
    const tag = el.tagName.toLowerCase();
    if (["script", "style", "link", "meta", "iframe", "object", "embed", "video", "audio", "source", "picture", "svg", "image", "use", "form", "base", "frame", "applet", "track"].includes(tag)) out.push(`<${tag}>`);
    for (const name of LOADING) {
      const v = el.getAttribute(name);
      if (v === null || (tag === "a" && name === "href")) continue;
      // 브라우저처럼 탭·줄바꿈을 빼고 역빗금을 빗금으로 본 뒤, 쌍점(스킴)이나 빗금 둘로 시작하면 바깥으로 나갈 수 있는 주소다
      const u = v.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "").replace(/\\/g, "/");
      const hit = name === "style" ? /url\(|@import|\/\//i.test(u) : name === "srcset" || name === "imagesrcset" || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(u);
      if (hit) out.push(`${tag}[${name}]=${JSON.stringify(v)}`);
    }
  }
  return out;
}

const HOST = "track.example";
const OUT = `https://${HOST}/p.png?doc=1234`;

/** [꼴 이름, 문서 글] */
const FORMS: Array<[string, string]> = [
  ["대문자 스킴", `<img src="HTTPS://${HOST}/p.png">`],
  ["앞에 빈칸·탭·줄바꿈", `<img src=" \t&#10; ${OUT}">`],
  ["앞에 제어 글자", `<img src="&#1;&#31;${OUT}">`],
  ["문자 참조로 적은 스킴", `<img src="&#104;ttps://${HOST}/p.png">`],
  ["스킴 안에 낀 줄바꿈", `<img src="ht&#10;tps://${HOST}/p.png">`],
  ["스킴 안에 낀 탭", `<img src="h&#9;ttps://${HOST}/p.png">`],
  ["빗금 사이에 낀 줄바꿈", `<img src="https:/&#13;&#10;/${HOST}/p.png">`],
  ["빗금 없는 주소", `<img src="https:${HOST}/p.png">`],
  ["빗금 하나", `<img src="https:/${HOST}/p.png">`],
  ["빗금 셋", `<img src="https:///${HOST}/p.png">`],
  ["역빗금 스킴 주소", `<img src="https:\\\\${HOST}\\p.png">`],
  ["역빗금 둘로 시작", `<img src="\\\\${HOST}\\p.png">`],
  ["빗금 + 역빗금", `<img src="/\\${HOST}/p.png">`],
  ["역빗금 + 빗금", `<img src="\\/${HOST}/p.png">`],
  ["주소만 적은 꼴 앞의 탭", `<img src="&#9;//${HOST}/p.png">`],
  ["http 빗금 없는 주소", `<img src="http:${HOST}/p.png">`],
  ["마크다운 그림", `![직인](${OUT})`],
  ["마크다운 그림: 빗금 없는 주소", `![직인](https:${HOST}/p.png)`],
  ["마크다운 그림: 역빗금", `![직인](<https:\\\\${HOST}\\p.png>)`],
  ["마크다운 그림: 문자 참조", `![직인](&#104;ttps://${HOST}/p.png)`],
  ["마크다운 참조 꼴", `![직인][1]\n\n[1]: ${OUT}`],
  ["마크다운 참조 꼴: 주소만", `![직인][1]\n\n[1]: //${HOST}/p.png`],
  ["data: SVG 안의 바깥 참조", `<img src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><image href='${OUT}'/></svg>">`],
  ["srcset", `<img srcset="${OUT} 2x">`],
  ["imagesrcset·preload", `<link rel="preload" as="image" href="${OUT}" imagesrcset="${OUT} 2x">`],
  ["picture·source", `<picture><source srcset="${OUT}"><img src="${OUT}"></picture>`],
  ["svg image", `<svg><image href="${OUT}" xlink:href="${OUT}"/></svg>`],
  ["svg use", `<svg><use href="${OUT}#a"/></svg>`],
  ["video poster", `<video poster="${OUT}" src="${OUT}"></video>`],
  ["audio", `<audio src="${OUT}" autoplay></audio>`],
  ["input type=image", `<input type="image" src="${OUT}">`],
  ["object·embed", `<object data="${OUT}"></object><embed src="${OUT}">`],
  ["iframe", `<iframe src="${OUT}"></iframe>`],
  ["background 속성", `<table background="${OUT}"><tr><td background="${OUT}">칸</td></tr></table>`],
  ["style 속성", `<p style="background:url(${OUT})">글</p>`],
  ["style 요소의 @import", `<style>@import url(${OUT});</style>`],
  ["a 의 ping", `<a href="#a" ping="${OUT}">링크</a>`],
  ["meta refresh", `<meta http-equiv="refresh" content="0;url=${OUT}">`],
  ["base", `<base href="https://${HOST}/"><img src="p.png">`],
  ["form", `<form action="${OUT}"><button formaction="${OUT}">보내기</button></form>`],
  ["HTML 주석 안", `<!-- <img src="${OUT}"> -->`],
  ["자동 링크", `<${OUT}> 와 ${OUT}`],
  ["long desc·cite", `<img longdesc="${OUT}" alt="그림"><blockquote cite="${OUT}">인용</blockquote>`],
];

describe.skipIf(!hasDom)("글 보기: 바깥 주소의 여러 꼴", () => {
  it.each(FORMS)("%s", async (_name, text) => {
    const body = await show(`# 안내\n\n${text}\n\n끝 문단`);
    // longdesc·cite 는 브라우저가 불러오지 않는 속성이라 보지 않는다 (LOADING 에 없다)
    expect(loads(body)).toEqual([]);
    expect(body.textContent).toContain("끝 문단");
    expect(body.textContent).not.toMatch(/[—–]/);
  });

  it("바깥 그림 자리에는 어느 곳의 그림인지 적는다 (역빗금·빗금 없는 꼴도 호스트를 읽는다)", async () => {
    for (const src of [`https:${HOST}/p.png`, `https:\\\\${HOST}\\p.png`, `\\\\${HOST}\\p.png`, `https:/&#13;&#10;/${HOST}/p.png`]) {
      const body = await show(`<img src="${src}" alt="로고">`);
      expect(body.querySelectorAll("[data-outside-image]").length, src).toBe(1);
      expect(body.textContent, src).toContain(HOST);
      act(() => root?.unmount());
      root = null;
      document.body.innerHTML = "";
    }
  });

  it("문서 안 그림(상대 경로)은 그대로 그린다: 쌍점이 이름 뒤쪽에 있거나 폴더 이름이 http 인 것도", async () => {
    const body = await show(`![그림](images/보고/그림1.png)\n\n<img src="./images/a.png" alt="a">\n\n<img src="http/b.png" alt="b">\n\n<img src="images/12:30.png" alt="c">`);
    expect([...body.querySelectorAll("img")].map((i) => decodeURI(i.getAttribute("src") ?? ""))).toEqual(["images/보고/그림1.png", "./images/a.png", "http/b.png", "images/12:30.png"]);
    expect(body.querySelectorAll("[data-outside-image]").length).toBe(0);
  });
});
