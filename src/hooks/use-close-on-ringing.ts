import * as React from 'react'

import { useApp } from '@/contexts/app-context'

/**
 * 鳴り始めたら close を呼ぶ。開いているダイアログを閉じるのに使う。
 *
 * 停止画面（RingingTakeover）はアプリ全体を覆う前提だが、ダイアログは body 直下に
 * ポータルされるため、開いたまま鳴り出すと停止画面より上に残り、停止画面が隠れる。
 * 停止画面の重なり順を上げるだけでは足りない。モーダルのダイアログは開いている間
 * ダイアログの外への操作を止めるので、停止画面の「タップして許可」が押せなくなる。
 * だから鳴り始めた時点でダイアログのほうを閉じる。入力途中の内容は失われるが、
 * 鳴動中はどのみち鳴っているアラームの変更を受け付けない。
 */
export function useCloseOnRinging(close: () => void): void {
  const { ringingStatus } = useApp()
  const ringing = (ringingStatus?.ringingIds ?? []).length > 0
  // close は描画のたびに作り直されるので、依存に入れず「鳴り始め」だけで呼ぶ
  const onRingingStart = React.useEffectEvent(close)
  React.useEffect(() => {
    if (ringing) onRingingStart()
  }, [ringing])
}
