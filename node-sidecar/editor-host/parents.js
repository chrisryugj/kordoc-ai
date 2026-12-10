/** 중계 페이지(host.js)가 개발 화면 서버(127.0.0.1·localhost 의 모든 포트)를 부모로 받을지.
 *  편집기 서버(src/core/editor-server)는 이 주소를 파일 대신 엔진의 표지로 내준다: Rust 개발 빌드·화면 검증 중계기가
 *  KORDOC_EDITOR_DEV=1 로 띄운 엔진만 true. 이 파일은 그 밖의 길로 열 때의 기본값이다(받지 않음) */
export const DEV_PARENTS = false;
