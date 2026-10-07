import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // тесты БД используют одну локальную базу — гоняем последовательно
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 60000,
    globalSetup: ['tests/local/global-setup.ts'],
  },
});
