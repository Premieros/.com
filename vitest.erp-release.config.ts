import { defineConfig } from 'vitest/config';

// This suite requires exact review SQL applied to a disposable database.
// The unmodified baseline deliberately uses vitest.integration.config.ts instead.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/release-review/erp002-authorized-inventory-regression.test.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
