/** 97차 k42: 창의 CSP 에 form-action·base-uri 가 없었다. 이 둘은 default-src 를 물려받지 않아, 문서 글 거르기가 한 번 뚫리면
 *  <form action="https://밖"> 제출과 <base href="https://밖/"> 로 상대 주소를 바깥으로 돌리는 것을 막는 겹이 없었다.
 *  둘 다 'none' 으로 둔다. 앱 화면은 양식을 주소로 보내지 않고(<form> 은 모두 onSubmit 에서 preventDefault) <base> 도 쓰지 않는다:
 *  그 전제가 깨지면(화면에 action 든 form·base 가 생기면) 이 시험이 알린다 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const csp = (JSON.parse(readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8")) as { app: { security: { csp: string } } }).app.security.csp;
const directive = (name: string) => csp.split(";").map((d) => d.trim().split(/\s+/)).find((d) => d[0] === name)?.slice(1);

const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
});

describe("창 CSP: default-src 를 물려받지 않는 지시문", () => {
  it("form-action·base-uri·object-src 는 'none'", () => {
    expect(directive("form-action")).toEqual(["'none'"]);
    expect(directive("base-uri")).toEqual(["'none'"]);
    expect(directive("object-src")).toEqual(["'none'"]);
  });

  it("앱 화면은 양식을 주소로 보내지 않고 base 를 쓰지 않는다", () => {
    const html = readFileSync(join(ROOT, "index.html"), "utf8");
    expect(html).not.toMatch(/<base\b|<form\b/i);
    const bad: string[] = [];
    for (const f of files(join(ROOT, "src"))) {
      const src = readFileSync(f, "utf8").replace(/\r\n/g, "\n");
      // <form> 은 onSubmit 을 달고(preventDefault 는 그 안에서), action·method 로 주소에 보내지 않는다. 스스로 제출(.submit())도 하지 않는다
      for (const m of src.matchAll(/<form\b.*$/gm)) if (!/onSubmit=/.test(m[0]) || /\b(?:action|method)=/.test(m[0])) bad.push(`${f}: ${m[0].slice(0, 80)}`);
      if (/<base\b/.test(src) || /\.submit\(\)/.test(src) || /\bformAction=/.test(src)) bad.push(`${f}: base·submit()·formAction`);
    }
    expect(bad).toEqual([]);
  });
});
