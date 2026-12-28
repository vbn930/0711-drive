import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'tests/unit/**/*.test.ts',
      'tests/drive-regression/**/*.test.ts',
      'tests/fleet/**/*.test.ts',
      'tests/minimap/**/*.test.ts',
      'tests/geo/**/*.test.ts',
      'tests/world/**/*.test.ts',
      'tests/physics/**/*.test.ts',
      'tests/scenery/**/*.test.ts',
      'tests/ux/**/*.test.ts',
      'tests/integration/**/*.test.ts',
    ],
    environment: 'node',
  },
});
