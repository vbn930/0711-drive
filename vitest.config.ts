import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'tests/unit/**/*.test.ts',
      'tests/drive-regression/**/*.test.ts',
      'tests/fleet/**/*.test.ts',
      'tests/minimap/**/*.test.ts',
    ],
    environment: 'node',
  },
});
