import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.js'],
    testTimeout: 30000,
    hookTimeout: 30000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js', 'eval/**/*.js'],
      // Small start-up files: they only wire real services and call tested functions.
      exclude: ['src/server.js', 'src/ingest.js', 'src/mcp-stdio.js', 'eval/run.js'],
      reporter: ['text', 'html'],
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 }
    }
  }
});
