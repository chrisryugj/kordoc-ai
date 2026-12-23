/** AI 연결 값 다듬기: 주소·모델 이름·키는 다른 곳에서 복사해 붙여 넣는 값이라 앞뒤에 빈칸이 딸려 온다.
 *  그대로 저장하면 주소 뒤에 "/chat/completions" 가 붙어 없는 주소(/v1%20/…)를 부르고, 끝에 빈칸이 붙은 모델 이름은 서버에 없는 모델이다.
 *  칸에서는 끝 빈칸이 보이지 않아 사용자가 고칠 곳을 찾지 못한다. 저장·모델 불러오기 전에 이 칸들의 앞뒤 빈칸만 뗀다(파일 경로는 그대로) */

const TRIMMED = new Set(["base_url", "model", "vision_model", "api_key"]);

export function tidyAi<T extends object>(ai: T): T {
  const out = { ...ai } as Record<string, unknown>;
  for (const [slot, value] of Object.entries(out)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    out[slot] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, TRIMMED.has(k) && typeof v === "string" ? v.trim() : v]));
  }
  return out as T;
}
