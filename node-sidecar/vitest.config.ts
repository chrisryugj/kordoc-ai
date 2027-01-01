import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globalSetup: ['./tests/real-outputs-guard.ts'],
    // CI 실행기는 이 PC 보다 몇 배 느리고 때마다 다르다: 시험이 멈춘 것인지만 가리면 되므로 넉넉히
    testTimeout: process.env.CI ? 60_000 : 10_000,
    hookTimeout: process.env.CI ? 60_000 : 10_000,
  },
});
