import { defineConfig } from "vitest/config";

// 화면 쪽 시험: 순수 로직(DOM 없이)과 부품 시험(.test.tsx, jsdom 은 src/test/dom.ts 가 엔진 개발 의존에서 빌려 온다). 엔진 시험은 node-sidecar 에서 따로 돈다
export default defineConfig({
  test: { include: ["src/**/*.test.ts", "src/**/*.test.tsx"], environment: "node" },
});
