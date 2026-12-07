import path from 'node:path'
import { defineConfig } from 'vitest/config'

/**
 * 層3のテスト（e2e/）の設定。npm run test:e2e で実行する。
 *
 * PC 上の mosquitto と、onealarm-fw の疑似ファームウェアのビルド結果が要るため、
 * いつもの npm run test とは分ける。手順は e2e/README.md。
 * mosquitto と疑似ファームウェアをファイルごとに 1 つずつ動かすので、ファイルは並列に実行しない
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    include: ['e2e/**/*.e2e.test.ts'],
    fileParallelism: false,
    // アプリ側は実時間で動くため、再接続などを待つ
    testTimeout: 60_000,
    hookTimeout: 30_000,
  },
})
