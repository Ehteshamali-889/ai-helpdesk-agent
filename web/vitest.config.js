import { defineConfig } from 'vitest/config';

export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.jsx'],
    coverage: {
      provider: 'v8',
      include: ['app/**/*.{js,jsx}', 'lib/**/*.js'],
      reporter: ['text'],
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 }
    }
  }
});
