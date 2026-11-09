import { createFileRoute } from '@tanstack/react-router'

import { TabHeader } from '@/components/layout/tab-header'
import { ConnectionSettings } from '@/components/settings/connection-settings'
import { DemoPanel } from '@/components/settings/demo-panel'
import { SensorSettings } from '@/components/settings/sensor-settings'
import { VersionStatus } from '@/components/version/version'

export const Route = createFileRoute('/settings')({
  component: Settings,
})

/**
 * 「設定」タブ。出すのは MQTT の接続設定と dev 用の操作だけ。
 * 接続設定は「接続状態 / ブローカー / エッジデバイス」をそれぞれカードに分け、
 * コマンド送信とログは日常的な設定ではないため開発ツール（DemoPanel）側に置いている。
 * DemoPanel もカードなので、並べたときの見た目は揃う。
 *
 * 外側の余白（space-y-6）をカード間（space-y-4）より広く取っているのは、
 * 接続設定の群と開発ツールが別のまとまりであることを示すため。
 */
// src/vite-env.d.ts など
declare const __APP_VERSION__: string;
const version = __APP_VERSION__;

function Settings() {

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto pb-nav">
      <TabHeader title="設定" />

      <ConnectionSettings />

      <SensorSettings />

      <VersionStatus version={version} />


      {/* 本来は外から起きる状態を切り替える操作なので、本番ビルドには残さない。
          載せ替え後は実機へコマンドを送る口になり、鳴動を止める手段を増やしてしまう。 */}
      {import.meta.env.DEV && <DemoPanel />}
    </div>
  )
}
