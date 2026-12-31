import { defineConfig } from 'vitest/config';

// Tests read the packages from source, so a stale build can never be what is tested.
const conditions = ['teambus-source'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: { hookTimeout: 30_000, include: ['packages/*/test/**/*.test.ts'] },
});
