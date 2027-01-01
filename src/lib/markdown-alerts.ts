/** 글 보기에서 GitHub 알림 상자("> [!NOTE]")의 표시를 우리말 이름으로 바꾼다 (react-markdown 의 remark 처리기) */
// 이름은 엔진이 문서로 만들 때 쓰는 말과 같다 (node-sidecar/src/core/style/normalize.ts)
const NAMES: Record<string, string> = { note: "참고", tip: "도움말", important: "중요", warning: "주의", caution: "경고" };
const MARK = /^\[!(note|tip|important|warning|caution)\][ \t]*(?=\n|$)/i;

interface Node { type: string; value?: string; children?: Node[] }

export function remarkAlerts() {
  return (tree: Node) => {
    const stack = [tree];
    for (let n = stack.pop(); n; n = stack.pop()) {
      if (n.type === "blockquote") {
        const first = n.children?.[0]?.type === "paragraph" ? n.children[0] : undefined;
        const text = first?.children?.[0];
        const m = text?.type === "text" ? MARK.exec(text.value!) : null;
        if (m) {
          text!.value = text!.value!.slice(m[0].length);
          first!.children!.unshift({ type: "strong", children: [{ type: "text", value: NAMES[m[1].toLowerCase()] }] });
        }
      }
      if (n.children) stack.push(...n.children);
    }
  };
}
