/** 기관 배포 설정이 틀린 값 대신 가장 조이는 값으로 고정한 칸(엔진 policy.ts FAILSAFE 의 열쇠)을 화면 말로.
 *  예전 안내는 실제로 고정한 칸과 상관없이 "AI 끔·폐쇄망 모드 켬 등"이라 적었다(64차) */
const FAILSAFE_TEXT: Record<string, string> = {
  "ai.provider": "AI 끔",
  "privacy.offline": "폐쇄망 모드 켬",
  "ai.allow_subscription": "구독 계정 연결 막음",
  "ai.redact_before_cloud": "보내기 전 가리기 켬",
};

export function failsafeText(slots: readonly string[]): string {
  return [...new Set(slots)].map((s) => FAILSAFE_TEXT[s] ?? s).join("·");
}
