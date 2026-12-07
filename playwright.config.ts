import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, devices } from '@playwright/test'

/**
 * 層4のテスト（e2e/ui/）の設定。npm run test:ui で実行する。
 *
 * 利用者に配るものと同じ本番ビルドを vite preview で配信して操作する。開発用のサーバーには
 * 強制停止などデモの操作が入っていて、本番にそれが無いことを確かめられないため。
 * mosquitto と onealarm-fw の疑似ファームウェアは、層3と同じく各テストが起動する。手順は e2e/README.md
 */

const PORT = 4317
// vite.config.ts と同じく、certificates/ に証明書があれば preview は HTTPS で配信する
const https = fs.existsSync(path.resolve(import.meta.dirname, 'certificates/localhost.pem'))
const baseURL = `${https ? 'https' : 'http'}://localhost:${PORT}`

export default defineConfig({
  testDir: 'e2e/ui',
  testMatch: '**/*.ui.spec.ts',
  // mosquitto と疑似ファームウェアをテストごとに動かすので、並列にはしない
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Pixel 7'],
    baseURL,
    // ブローカーの wss も、手元の preview の HTTPS も自己署名の証明書を使う
    ignoreHTTPSErrors: true,
    // 加速度センサーの許可のダイアログは、ここで許可済みにしておく
    permissions: ['geolocation', 'accelerometer', 'gyroscope'],
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
    url: baseURL,
    ignoreHTTPSErrors: true,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
})
