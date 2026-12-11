/** 인쇄 화면의 오류 문장. 인쇄는 문서를 PDF 로 만들어 보내는데, 그 PDF 를 만드는 Edge·Chrome 을 기관 정책이 막은 PC 에
 *  예전 엔진은 "Edge나 Chrome을 설치하세요"라고 했다(깔려 있는데 막힌 것). 지금 엔진은 그 갈래를 BROWSER_BLOCKED 문장으로 나눠 주고,
 *  인쇄 화면은 그 문장을 인쇄에 맞는 할 일(한글에서 열어 인쇄)로 바꿔 보인다. 엔진 문장은 node-sidecar/src/core/export/chromium.ts (시험이 맞춰 본다) */

/** 엔진 BROWSER_BLOCKED 의 앞머리 */
export const BROWSER_BLOCKED_HEAD = "PDF를 만드는 데 쓰는 Edge·Chrome을 띄우지 못했습니다";

export const PRINT_BLOCKED = "인쇄할 PDF를 만드는 Edge·Chrome을 띄우지 못했습니다. 기관 보안 정책이 화면 없는 실행을 막았을 수 있습니다. 한글에서 문서를 열어 인쇄하거나, 기관 정보통신 담당자에게 문의하세요.";

/** 브라우저를 막은 PC 의 오류인가 (설치 안내가 아니다) */
export const isBrowserBlocked = (msg: string) => msg.includes(BROWSER_BLOCKED_HEAD);

/** 인쇄 화면에 보일 오류 문장 (그 밖의 오류는 그대로) */
export const printErrorText = (msg: string) => (isBrowserBlocked(msg) ? PRINT_BLOCKED : msg);
