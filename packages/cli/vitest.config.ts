import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['src/**/*.test.ts']
  },
  resolve: {
    alias: {
      '@zana-ai/zcc-plugin-sdk/server': resolve(__dirname, '../plugin-sdk/src/server.ts'),
      '@zana-ai/zcc-plugin-sdk/host': resolve(__dirname, '../plugin-sdk/src/host.ts'),
      '@zana-ai/zcc-plugin-sdk': resolve(__dirname, '../plugin-sdk/src/index.ts'),
      '@zana-ai/zcc-plugin-templates': resolve(__dirname, '../plugin-templates/src/index.ts'),
      '@zana-ai/zcc-plugin-build': resolve(__dirname, '../plugin-build/src/index.ts'),
      '@zana-ai/zcc-control/project-assets': resolve(__dirname, '../control-sdk/src/project-assets.ts'),
      '@zana-ai/zcc-control': resolve(__dirname, '../control-sdk/src/index.ts')
    }
  }
});
