/** "몇 쪽씩" 숫자 칸: 치는 동안은 친 글자를 그대로 두고 1 이상인 수일 때만 값으로 받는다.
 *  받을 때마다 1 이상으로 맞춰 되돌려 넣으면 칸을 비우는 순간 "1" 이 되어, 2 를 지우고 10 을 치면 "110" 이 됐다(PDF 작업·여러 파일의 PDF 나누기).
 *  빈 칸·0·음수는 받지 않고, 칸을 벗어나면 받은 값으로 되돌린다 */
import { useEffect, useState } from "react";

export function EveryInput({ value, max, className = "kd-input", onChange }: { value: number; max?: number; className?: string; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText((t) => (Number(t) === value ? t : String(value))), [value]);
  return (
    <input className={className} type="number" min={1} max={max} value={text} aria-label="몇 쪽씩"
      onChange={(e) => {
        setText(e.target.value);
        const n = Math.floor(Number(e.target.value));
        if (n >= 1) onChange(n);
      }}
      onBlur={() => setText(String(value))} />
  );
}
