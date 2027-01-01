import { Children, memo, useState, useCallback, useMemo } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { Copy, Check, Sparkles, MessageSquareText } from "lucide-react";
import { Button } from "./Button";
import { Seg } from "../common/Field";
import { Tooltip } from "./Tooltip";
import { showMenu } from "./menu";
import { useAsk } from "./useAsk";
import { openExternal } from "../../lib/native";
import { displayHref, hrefHost, isExternalHref, linkMismatch, showsOwnHref } from "../../lib/links";
import { remarkAlerts } from "../../lib/markdown-alerts";
import { clipMarkdown } from "../../lib/markdown-clip";
import { num } from "../../lib/format";
import { Note } from "../common/Status";
// "글만" 저장과 같은 변환 (엔진 정본, 의존 없는 순수 함수): 표시를 걷고 표는 탭으로 이은 줄
import { markdownToPlain } from "../../../node-sidecar/src/core/converter/plain";

interface MarkdownViewerProps {
  markdown: string;
  onSummarize?: () => void;
  isSummarizing?: boolean;
  maxHeight?: number;
  /** true이면 maxHeight 무시, 부모 flex 컨테이너 높이를 채움 */
  fillHeight?: boolean;
  /** 글 파일(.txt 등): 마크다운으로 해석하지 않고 그대로 보인다 */
  plain?: boolean;
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }
}

/** 주소를 브라우저가 풀 때처럼 다듬는다: 탭·줄바꿈은 어디에 있든 빼고, 앞의 빈칸·제어 글자를 떼고, 역빗금은 빗금으로 본다 */
const tidyUrl = (src: string) => src.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "").replace(/\\/g, "/");
/** 바깥 주소의 그림인가: 스킴이 http·https 이거나 주소만 적은 "//호스트/…" 꼴(Windows 창에서는 http 로 풀린다).
 *  첫머리 글자("http(s)://"·"//")로만 보았더니 브라우저가 같은 바깥 주소로 푸는 꼴이 그대로 그림 태그가 됐다(97차 k42):
 *  빗금이 없거나 하나인 "https:호스트/…"(창 주소와 스킴이 다르면 호스트로 풀린다), 역빗금 "https:\\호스트"·"\\호스트"·"/\호스트", 빗금 사이에 낀 줄바꿈 */
const isOutsideImage = (src: unknown): src is string => typeof src === "string" && /^(?:https?:|\/\/)/i.test(tidyUrl(src));
/** 바깥 그림 주소를 보여 줄 꼴("https://호스트/…")로 */
const outsideHref = (src: string) => tidyUrl(src).replace(/^(?:(https?:)\/*|\/+)/i, (_m, scheme: string | undefined) => `${scheme ?? "https:"}//`);

const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [
    // picture·source 는 뺀다(안의 img 는 남는다): source 의 srcset 이 바깥 주소를 그대로 실었다
    ...(defaultSchema.tagNames ?? []).filter((t) => t !== "source" && t !== "picture"),
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "colgroup", "col", "br",
    // 밑줄·형광·가운데: 한글 문서의 밑줄이 <u> 로 나오는데 기본 목록에 없어 꾸밈이 빠졌다
    "u", "mark", "center",
  ],
  protocols: { ...defaultSchema.protocols, src: [...(defaultSchema.protocols?.src ?? []), "data"] },
  attributes: {
    ...defaultSchema.attributes,
    th: [...(defaultSchema.attributes?.th ?? []), "colSpan", "rowSpan", "colspan", "rowspan"],
    td: [...(defaultSchema.attributes?.td ?? []), "colSpan", "rowSpan", "colspan", "rowspan"],
  },
};
// 그릴 때마다 새 배열을 주면 react-markdown 이 처리기를 다시 만든다
const REMARK = [remarkGfm, remarkAlerts];
const REHYPE: React.ComponentProps<typeof ReactMarkdown>["rehypePlugins"] = [rehypeRaw, [rehypeSanitize, sanitizeSchema]];
// 거르기(sanitize)가 id 앞에 "user-content-" 를 붙인다. 각주 처리기도 같은 말을 붙여 두 번이 되면 각주 번호가 가리키는 곳이 없어 앞말을 비운다
const FOOTNOTES: React.ComponentProps<typeof ReactMarkdown>["remarkRehypeOptions"] = { clobberPrefix: "", footnoteLabel: "각주", footnoteBackLabel: "본문으로" };
/** 목록 태그 사이에 낀 줄바꿈을 뺀다. 항목이 pre-line 이라 그대로 두면 번호만 한 줄이 되고 글이 다음 줄로 간다 */
const noBreaks = (children: React.ReactNode) => Children.toArray(children).filter((c) => c !== "\n");
/** 글 안의 자리(#…)로: 각주 번호와 되돌아가기 */
function goInside(from: HTMLElement, href: string) {
  const want = `user-content-${href.slice(1)}`;
  const to = [...(from.closest(".markdown-body")?.querySelectorAll("[id]") ?? [])].find((el) => el.id === want || encodeURI(el.id) === want);
  to?.scrollIntoView({ block: "center" });
}

/** 글에 직접 넣은 그림(data:)은 이 창 밖으로 나가지 않아 보인다. 그림 형식만 받고 나머지 주소는 기본 거르기 그대로 */
const INLINE_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,/i;
const urlTransform: React.ComponentProps<typeof ReactMarkdown>["urlTransform"] = (url, key, node) =>
  (key === "src" && node.tagName === "img" && INLINE_IMAGE.test(url) ? url : defaultUrlTransform(url));

/** 문서 안 그림. 글만 뽑아 보는 창이라 그림 파일이 없을 때가 많다: 못 불러오면 깨진 그림 표시 대신 이름을 글로 */
function DocImage({ src, alt, ...props }: React.ComponentProps<"img">) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <span className="kd-muted">[그림{alt ? `: ${alt}` : ""}]</span>;
  return <img src={src} alt={alt ?? ""} {...props} onError={() => setFailed(true)} />;
}

export function MarkdownViewer({ markdown, onSummarize, isSummarizing, maxHeight = 500, fillHeight, plain }: MarkdownViewerProps) {
  const [view, setView] = useState<"rendered" | "source">("rendered");
  const [copied, setCopied] = useState<"" | "md" | "plain">("");
  // 그릴 양의 상한: 큰 표는 앞부분만 그린다(react-markdown 이 주 스레드를 몇 분씩 잡았다). 상한 아래는 글 그대로. 복사·원문은 전체
  const clip = useMemo(() => (plain ? { markdown, hiddenRows: 0, cut: false } : clipMarkdown(markdown)), [markdown, plain]);

  const handleCopy = useCallback(async (kind: "md" | "plain") => {
    // 메신저용: 마크다운 표시(#·|·**·\~)를 걷고 표는 칸을 탭으로 이은 줄로. 글 파일은 이미 꾸밈이 없다
    await copyText(kind === "plain" && !plain ? markdownToPlain(markdown) : markdown);
    setCopied(kind);
    setTimeout(() => setCopied(""), 2000);
  }, [markdown, plain]);

  // 문서 속 링크: 글이 곧 그 주소면 바로 열고, 아니면 실제로 갈 주소를 보이고 묻는다 (밖에서 온 문서의 링크는 글과 다른 곳으로 갈 수 있다)
  const { ask, dialog } = useAsk();
  const openLink = useCallback(async (href: string | undefined, text: string) => {
    if (!isExternalHref(href)) return;
    if (showsOwnHref(text, href)) { void openExternal(href); return; }
    const fake = linkMismatch(text, href);
    const a = await ask({
      title: fake ? "보이는 주소와 다른 링크" : "링크 열기",
      body: (
        <div className="flex flex-col gap-2">
          <p className="kd-text">{fake
            ? <>링크 글에 보이는 곳은 <b>{fake.shown}</b>인데 실제로는 아래 주소({fake.real})로 갑니다. 속이는 링크일 수 있으니 문서를 보낸 곳에 확인한 뒤 여세요.</>
            : /^mailto:/i.test(href) ? "메일 프로그램으로 아래 주소에 보낼 메일을 엽니다." : "기본 브라우저로 아래 주소를 엽니다. 믿을 수 있는 곳인지 확인한 뒤 여세요."}</p>
          <p className="kd-inset kd-small px-3 py-2" style={{ overflowWrap: "anywhere" }}>{displayHref(href)}</p>
        </div>
      ),
      choices: [{ id: "cancel", label: "취소", variant: "ghost" }, { id: "open", label: fake ? "그래도 열기" : "열기" }],
    });
    if (a === "open") void openExternal(href);
  }, [ask]);

  if (!markdown) return null;

  return (
    <div className={`card overflow-hidden${fillHeight ? " flex flex-col flex-1 min-h-0" : ""}`}>
      {/* Toolbar */}
      <div
        className="flex items-center justify-between px-4 py-2"
        style={{ borderBottom: "1px solid var(--color-border)" }}
      >
        <div className="flex items-center gap-1">
          {/* 보기 바꾸기는 앱의 다른 갈래 고르기와 같은 부품 (고른 칸 표시·누름 크기·화면 읽기 상태가 같다) */}
          {plain ? <span className="ts-2xs font-semibold" style={{ color: "var(--color-text-muted)" }}>글 파일 그대로</span> : (
            <Seg label="글 보기 방식" value={view} onChange={setView} options={[{ value: "rendered", label: "미리보기" }, { value: "source", label: "원문" }]} />
          )}
        </div>

        <div className="flex items-center gap-2">
          <Tooltip content="메신저·메일에 붙이기 좋게 표시 없이 복사합니다. 표는 칸마다 탭으로 나눕니다">
          <Button variant="ghost" size="sm" onClick={() => void handleCopy("plain")}>
            <span className="flex items-center gap-1">
              {copied === "plain" ? <><Check size={13} /> 복사됨</> : <><MessageSquareText size={13} /> 메신저용 복사</>}
            </span>
          </Button>
          </Tooltip>
          {!plain && (
          <Tooltip content="#·| 같은 표시가 붙은 마크다운 글 그대로 복사">
          <Button variant="ghost" size="sm" onClick={() => void handleCopy("md")}>
            <span className="flex items-center gap-1">
              {copied === "md" ? <><Check size={13} /> 복사됨</> : <><Copy size={13} /> 글(마크다운) 복사</>}
            </span>
          </Button>
          </Tooltip>
          )}
          {onSummarize && (
            <Tooltip content="AI로 핵심 내용 요약">
            <Button variant="secondary" size="sm" onClick={onSummarize} disabled={isSummarizing}>
              <span className="flex items-center gap-1">
                {isSummarizing ? (
                  <><span className="w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" /> 요약하는 중</>
                ) : (
                  <><Sparkles size={13} /> AI 요약</>
                )}
              </span>
            </Button>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Content */}
      <div
        className={`overflow-y-auto${fillHeight ? " flex-1 min-h-0" : ""}`}
        style={fillHeight ? undefined : { maxHeight }}
        onContextMenu={(e) => {
          const picked = window.getSelection()?.toString() ?? "";
          showMenu(e, [
            { label: "고른 글 복사", icon: <Copy size={14} />, shortcut: "Ctrl+C", disabled: !picked.trim(), hint: picked.trim() ? undefined : "먼저 글을 끌어서 고르세요", onClick: () => void copyText(picked) },
            { type: "separator" },
            { label: "글 전체 복사", icon: <MessageSquareText size={14} />, onClick: () => void handleCopy("plain") },
            ...(plain ? [] : [{ label: "글(마크다운) 전체 복사", onClick: () => void handleCopy("md") }]),
          ], { label: "본문 메뉴" });
        }}
      >
        {plain ? (
          <pre className="p-5 ts-sm whitespace-pre-wrap" style={{ color: "var(--color-text-secondary)", fontFamily: "inherit", lineHeight: 1.7, overflowWrap: "anywhere" }}>{markdown}</pre>
        ) : view === "rendered" ? (
          <div className="markdown-body p-5 ts-sm">
            {clip.cut && (
              <div className="mb-4">
                <Note tone="info">{clip.hiddenRows > 0
                  ? `표가 커서 앞부분만 보입니다. 나머지 ${num(clip.hiddenRows)}행은 오른쪽 읽기 › 표 뽑기로 엑셀에 담거나, 내보내기 › 다른 형식으로 저장으로 파일을 만들어 확인하세요.`
                  : "글이 길어 앞부분만 보입니다. 나머지는 오른쪽 내보내기 › 다른 형식으로 저장으로 파일을 만들어 확인하세요."}</Note>
              </div>
            )}
            <Rendered markdown={clip.markdown} onLink={openLink} />
          </div>
        ) : (
          <pre
            className="p-5 ts-2xs text-mono whitespace-pre-wrap overflow-x-auto"
            style={{ color: "var(--color-text-secondary)", backgroundColor: "var(--color-bg-primary)" }}
          >
            {markdown}
          </pre>
        )}
      </div>
      {dialog}
    </div>
  );
}

/** 마크다운을 그린 본문 — 글이 바뀔 때만 다시 푼다. 긴 문서는 푸는 데 오래 걸려, 복사됨 표시나 메뉴 같은 작은 변화마다 다시 풀면 화면이 버벅인다.
 *  onLink: 링크를 눌렀을 때 (주소, 보이는 글). 바뀌지 않는 함수를 넘겨야 다시 풀지 않는다 */
const Rendered = memo(function Rendered({ markdown, onLink }: { markdown: string; onLink: (href: string | undefined, text: string) => void }) {
  return (
            <ReactMarkdown
              remarkPlugins={REMARK}
              rehypePlugins={REHYPE}
              urlTransform={urlTransform}
              remarkRehypeOptions={FOOTNOTES}
              components={{
                h1: (props) => <h1 style={{ fontSize: "var(--fs-h2)", fontWeight: 700, marginTop: "0.8em", marginBottom: "0.4em", color: "var(--color-text-primary)" }} {...props} />,
                h2: (props) => <h2 style={{ fontSize: "var(--fs-h3)", fontWeight: 700, marginTop: "0.7em", marginBottom: "0.3em", color: "var(--color-text-primary)", borderBottom: "1px solid var(--color-border)", paddingBottom: "0.2em" }} {...props} />,
                h3: (props) => <h3 style={{ fontSize: "var(--fs-body)", fontWeight: 700, marginTop: "0.6em", marginBottom: "0.2em", color: "var(--color-text-primary)" }} {...props} />,
                p: (props) => <p style={{ marginBottom: "0.75em", lineHeight: "1.7", color: "var(--color-text-secondary)", whiteSpace: "pre-line" }} {...props} />,
                // 할 일 목록은 확인란이 표시라 점을 찍지 않는다
                ul: ({ node: _node, children, ...props }) => <ul style={{ marginLeft: "1.5em", marginBottom: "0.75em", listStyleType: props.className?.includes("contains-task-list") ? "none" : "disc", color: "var(--color-text-secondary)" }} {...props}>{noBreaks(children)}</ul>,
                ol: ({ node: _node, children, ...props }) => <ol style={{ marginLeft: "1.5em", marginBottom: "0.75em", listStyleType: "decimal", color: "var(--color-text-secondary)" }} {...props}>{noBreaks(children)}</ol>,
                li: ({ node: _node, children, ...props }) => <li style={{ marginBottom: "0.25em", lineHeight: "1.6", whiteSpace: "pre-line" }} {...props}>{noBreaks(children)}</li>,
                table: (props) => (
                  <div style={{ overflowX: "auto", marginBottom: "1em" }}>
                    <table style={{ borderCollapse: "collapse", width: "100%", fontSize: "var(--fs-small)" }} {...props} />
                  </div>
                ),
                thead: (props) => <thead style={{ backgroundColor: "var(--color-bg-tertiary)" }} {...props} />,
                // 정렬을 적은 칸(:---:)은 style 이 따로 온다. 통째로 바꾸면 테두리와 여백이 빠져 합친다
                th: ({ node: _node, style, ...props }) => <th style={{ border: "1px solid var(--color-border)", padding: "0.5em 0.75em", fontWeight: 600, textAlign: "left", color: "var(--color-text-primary)", whiteSpace: "nowrap", ...style }} {...props} />,
                td: ({ node: _node, style, ...props }) => <td style={{ border: "1px solid var(--color-border)", padding: "0.5em 0.75em", color: "var(--color-text-secondary)", ...style }} {...props} />,
                // 코드 블록은 줄바꿈으로 끝난다. 언어 이름만 보았더니 이름 없는 블록이 글 속 코드로 그려져 줄이 합쳐졌다
                code: ({ node: _node, className, children, ...props }) => (className?.includes("language-") || String(children).includes("\n")
                  ? <code className={className} style={{ fontFamily: "var(--font-mono)" }} {...props}>{children}</code>
                  : <code style={{ backgroundColor: "var(--color-bg-tertiary)", padding: "0.15em 0.35em", borderRadius: "3px", fontFamily: "var(--font-mono)", fontSize: "0.9em", color: "var(--color-accent)" }} {...props}>{children}</code>),
                pre: ({ node: _node, ...props }) => <pre style={{ backgroundColor: "var(--color-bg-tertiary)", padding: "1em", borderRadius: "6px", overflow: "auto", marginBottom: "1em", fontSize: "var(--fs-small)" }} {...props} />,
                section: ({ node: _node, ...props }) => <section style={props.className?.includes("footnotes") ? { borderTop: "1px solid var(--color-border)", marginTop: "1.5em", paddingTop: "0.75em", fontSize: "var(--fs-small)" } : undefined} {...props} />,
                mark: ({ node: _node, ...props }) => <mark style={{ backgroundColor: "#fde68a", color: "#1f2937", padding: "0 0.1em", borderRadius: "2px" }} {...props} />,
                blockquote: (props) => <blockquote style={{ borderLeft: "3px solid var(--color-accent)", paddingLeft: "1em", margin: "0.75em 0", color: "var(--color-text-muted)", fontStyle: "italic" }} {...props} />,
                hr: () => <hr style={{ border: "none", borderTop: "1px solid var(--color-border)", margin: "1.5em 0" }} />,
                // 바깥 주소의 그림은 그리지 않고 글로 보인다: 받은 문서의 글에 든 <img src="https://…"> 를 그리면 보낸 쪽이 문서를 연 때와
                // 이 PC 의 주소를 안다. 창의 CSP(img-src)가 한 번 더 막지만 그것 하나에 기대지 않는다. 문서 안 그림(상대 경로)은 그대로
                img: ({ node: _node, src, alt, ...props }) => (isOutsideImage(src)
                  ? <span className="kd-muted" data-outside-image="true" title={displayHref(outsideHref(src))}>[바깥 그림{alt ? ` "${alt}"` : ""}: {hrefHost(outsideHref(src)) || "다른 곳"}에서 불러오는 그림이라 보이지 않게 했습니다]</span>
                  : <DocImage src={src} alt={alt} {...props} />),
                // 말풍선에 실제로 갈 주소 (링크 글만 보고 누르지 않게)
                a: ({ href, ...props }) => <a style={{ color: "var(--color-accent)", textDecoration: "underline" }} href={href} {...props}
                  data-tip={isExternalHref(href) ? [props.title, displayHref(href)].filter(Boolean).join(" · ") : undefined}
                  onClick={(e) => { e.preventDefault(); if (href?.startsWith("#")) goInside(e.currentTarget, href); else onLink(href, e.currentTarget.textContent ?? ""); }} />,
                strong: (props) => <strong style={{ fontWeight: 600, color: "var(--color-text-primary)" }} {...props} />,
              }}
            >
              {markdown}
            </ReactMarkdown>
  );
});
