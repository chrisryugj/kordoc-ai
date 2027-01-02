/** 문서 암호: 한글 문서에 열기 암호를 건 사본, 암호를 푼 사본 (원본은 그대로) */

import { useState } from "react";
import { Lock, LockOpen } from "lucide-react";
import type { ToolProps } from "../ToolPanel";
import { useApp } from "../../../state/app";
import { rpc } from "../../../lib/rpc";
import { useTask } from "../../../hooks/useTask";
import { Button } from "../../ui/Button";
import { Field } from "../../common/Field";
import { ErrorLine, Note, SavedFile, Working } from "../../common/Status";
import { useUnlock } from "../locked";

/** 한글이 받는 길이(5~44타). 한글 암호는 글자판 타수로 셈해 앱이 걸 수 없다 (엔진도 같은 조건으로 거절한다) */
const ALLOWED = /^[\x20-\x7e]{5,44}$/;

export function PasswordTool({ doc, info }: ToolProps) {
  return info.encrypted ? <Unlock doc={doc} info={info} /> : <LockForm doc={doc} info={info} />;
}

const Wrong = ({ children }: { children: string }) => <span className="kd-docws-pw-error" role="alert">{children}</span>;

function Unlock({ doc }: ToolProps) {
  const { busy, unlock } = useUnlock();
  return (
    <div className="flex flex-col gap-3">
      <p className="kd-small text-pretty">암호 없이 열리는 사본을 저장하고 바로 엽니다. 원본은 암호가 걸린 채로 둡니다.</p>
      {busy ? <Working label="암호를 푸는 중" /> : <div><Button size="lg" onClick={() => unlock(doc)}><LockOpen size={15} /> 암호를 푼 사본 열기</Button></div>}
    </div>
  );
}

function LockForm({ doc, info }: ToolProps) {
  const { openDocs } = useApp();
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const task = useTask<{ output_path: string; warnings: string[] }>({ name: "암호 걸어 저장" });
  const hangul = /[^\x20-\x7e]/.test(pw);
  const differs = !!again && !pw.startsWith(again);
  const ready = ALLOWED.test(pw) && pw === again;

  const save = () => void task.run(({ signal }) => rpc("lock_doc", { path: doc.path, password: pw }, { signal })).then((r) => {
    if (r) { setPw(""); setAgain(""); }
  });

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (ready && !task.busy) save(); }}>
      <Field label="새 암호" hint={hangul ? <Wrong>한글은 쓸 수 없습니다. 영문·숫자·기호로 넣으세요.</Wrong> : "영문·숫자·기호 5~44자"}>
        <input className="kd-input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} aria-invalid={hangul} />
      </Field>
      <Field label="암호 확인" hint={differs ? <Wrong>두 암호가 다릅니다.</Wrong> : undefined}>
        <input className="kd-input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} aria-invalid={differs} />
      </Field>
      <p className="kd-small kd-muted text-pretty">암호를 잊으면 이 사본은 열 수 없습니다. 문서 정보의 제목과 작성자는 암호 없이도 보입니다.</p>
      {task.busy ? <Working label="암호를 거는 중" onCancel={task.cancel} /> : (
        <Button type="submit" size="lg" disabled={!ready} data-tip={`암호를 넣어야 열리는 사본을 저장합니다. 원본은 그대로 둡니다.${info.format === "hwpx" ? "" : " HWP 문서는 HWPX로 저장합니다."}`}><Lock size={15} /> 암호 걸어 저장</Button>
      )}
      <ErrorLine message={task.error} />
      {task.result && (
        <>
          <SavedFile path={task.result.output_path} label="암호를 건 사본을 저장했습니다"
            view={{ label: "사본 열어 보기", onClick: () => openDocs([task.result!.output_path], { copyOf: { path: doc.path, what: "암호를 건 사본" } }) }} />
          {task.result.warnings.map((w) => <Note key={w} tone="info">{w}</Note>)}
          <Note tone="info">원본에는 암호가 없습니다. 보낼 때는 이 사본을 쓰세요.</Note>
        </>
      )}
    </form>
  );
}
