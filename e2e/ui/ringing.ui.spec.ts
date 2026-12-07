import path from 'node:path'

import { expect, test as base, type BrowserContext, type Page } from '@playwright/test'

import { Broker, EdgeHost, MON_0659_JST, makeTempDir, waitUntil } from '../harness'

/**
 * 層4: 利用者と同じ本番ビルドの画面を操作し、疑似ファームウェアまで通す。
 * testing.md の保証4（止め方は停止地点への到着だけ）と、歩いている間の一時停止を確かめる。
 *
 * 層3が EdgeClient を直接呼ぶのに対し、ここでは現在地と加速度センサーだけを外から動かし、
 * 停止や一時停止の電文はアプリ自身に送らせる。届いたかは疑似ファームウェアのログで見る。
 *
 * 準備（接続設定・停止地点・アラーム）は画面から入れず、保存先に直接置く。
 * 設定画面の操作はこの層で確かめたいことではなく、入れる手順が長いと失敗の原因が分かりにくいため。
 */

type Place = { readonly latitude: number; readonly longitude: number }

const HOME: Place = { latitude: 35.68, longitude: 139.76 }
/** 停止地点。自宅から 1 km ほど離す */
const GOAL: Place = { latitude: 35.689, longitude: 139.76 }
/** 歩行検知を有効にする地点。自宅と停止地点の間 */
const GATE: Place = { latitude: 35.684, longitude: 139.76 }

const ALARM_ID = 'alarm-e2e'

type StopPoint = { readonly id: string; readonly label: string; readonly at: Place }
const GOAL_POINT: StopPoint = { id: 'sm-goal', label: '駅', at: GOAL }
const GATE_POINT: StopPoint = { id: 'sm-gate', label: '玄関', at: GATE }

type Setup = {
  readonly host: EdgeHost
  /**
   * 疑似ファームウェアを 07:00:00 まで進め、画面が鳴動に切り替わるのを待つ。
   * 既定では、続けて加速度センサーを許可する
   */
  readonly ring: (options?: { allowSensor?: boolean }) => Promise<void>
}

/** ブローカーはファイル内で 1 つ。テストごとに機器 ID を変えて電文が混ざらないようにする */
let broker: Broker
let dir: string
let seq = 0
const hosts: EdgeHost[] = []

const test = base.extend<{ setup: (options?: { walkGate?: StopPoint }) => Promise<Setup> }>({
  // 第2引数は Playwright の fixture の受け渡し口。use という名前だと React のフックの lint に掛かる
  setup: async ({ page, context }, provide) => {
    await provide(async (options = {}) => {
      seq += 1
      const host = new EdgeHost(broker, `onealarm-ui-${seq}`, path.join(dir, `state-${seq}.json`))
      hosts.push(host)
      host.seedAlarms([
        {
          id: ALARM_ID,
          time: '07:00',
          days_of_week: ['Mon'],
          is_enabled: true,
          stop_method_id: GOAL_POINT.id,
          is_nfc_enabled: false,
        },
      ])
      await host.start()
      await host.syncTime(MON_0659_JST)

      await seedBrowser(page, {
        brokerUrl: broker.wsUrl,
        deviceId: host.deviceId,
        points: options.walkGate ? [GOAL_POINT, options.walkGate] : [GOAL_POINT],
        walkGate: options.walkGate ? { [ALARM_ID]: options.walkGate.id } : {},
      })
      await moveTo(context, HOME)
      await page.goto('/')
      // 一覧に保存済みのアラームが出れば、アプリはブローカー越しに機器とつながっている
      await expect(page.getByRole('switch', { name: '7:00 のアラームの有効/無効' })).toBeVisible()

      return {
        host,
        ring: async ({ allowSensor = true } = {}) => {
          await host.advance(60)
          await expect(page.getByText('アラームが鳴っています')).toBeVisible()
          // 加速度センサーの許可は、利用者と同じく鳴動画面のボタンから求める
          // （iOS と今の Chromium は画面操作の中でしか要求できない）
          if (allowSensor) await page.getByRole('button', { name: 'タップして許可' }).click()
        },
      }
    })
    for (const host of hosts.splice(0)) await host.kill()
  },
})

test.beforeAll(async () => {
  dir = makeTempDir()
  // アプリは本番と同じく wss:// しか受け付けない
  broker = await Broker.create(dir, { tls: true })
  await broker.start()
})

test.afterAll(async () => {
  await broker.stop()
})

test.beforeEach(async ({ page }) => {
  // 地図のタイルなど外のサーバーには取りに行かせない。結果が回線に左右されないように
  await page.route('**/*', (route) => {
    const host = new URL(route.request().url()).hostname
    return host === 'localhost' || host === '127.0.0.1' ? route.continue() : route.abort()
  })
})

async function seedBrowser(
  page: Page,
  seed: {
    brokerUrl: string
    deviceId: string
    points: readonly StopPoint[]
    walkGate: Record<string, string>
  },
): Promise<void> {
  // 形は src/lib/storage.ts のとおり
  const items = {
    'onealarm.mqtt-settings': {
      brokerUrl: seed.brokerUrl,
      deviceId: seed.deviceId,
      username: '',
      password: '',
    },
    'onealarm.stop-methods': seed.points.map((p) => ({
      id: p.id,
      label: p.label,
      lat: p.at.latitude,
      lng: p.at.longitude,
      radiusMeters: 30,
      createdAt: 0,
    })),
    'onealarm.walk-unlock-points': seed.walkGate,
  }
  await page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) {
      localStorage.setItem(key, JSON.stringify(value))
    }
  }, items)
}

async function moveTo(context: BrowserContext, place: Place): Promise<void> {
  await context.setGeolocation({ ...place, accuracy: 5 })
}

/**
 * 歩いているときの加速度を流し始める。重力込みの大きさが 100ms ごとに
 * 9.81 → 13.81 → 12.81 → 9.81 と山を作り、400ms ごとに 1 歩と数えられる
 * （lib/walk-detector.ts の閾値 1.2 と最小間隔 250ms を満たす）
 */
async function startWalking(page: Page): Promise<void> {
  await page.evaluate(() => {
    const zs = [9.81, 13.81, 12.81, 9.81]
    let i = 0
    const timer = setInterval(() => {
      const z = zs[i % zs.length]
      i += 1
      window.dispatchEvent(
        new DeviceMotionEvent('devicemotion', {
          acceleration: { x: 0, y: 0, z: 0 },
          accelerationIncludingGravity: { x: 0, y: 0, z },
          interval: 100,
        }),
      )
    }, 100)
    ;(window as unknown as { __walking: number }).__walking = timer as unknown as number
  })
}

/** 立ち止まる。加速度は重力だけになる */
async function stopWalking(page: Page): Promise<void> {
  await page.evaluate(() => {
    clearInterval((window as unknown as { __walking: number }).__walking)
  })
}

test.describe('層4: 画面から疑似ファームウェアまで', () => {
  test('停止地点に着くまで止まらず、着いたら止まる', async ({ page, context, setup }) => {
    const { host, ring } = await setup()
    await ring()

    // 本番の画面には、着かずに止める手段を出さない
    await expect(page.getByRole('button', { name: /強制停止/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /停止/ })).toHaveCount(0)

    // 自宅にいる間は鳴り続ける
    let mark = host.mark()
    await host.advance(5)
    expect(host.beepsSince(mark)).toBe(5)
    expect(host.hasLogSince(mark, '[cmd] stop')).toBe(false)

    // 停止地点に着くと、アプリが stop を送って止まる
    mark = host.mark()
    await moveTo(context, GOAL)
    await waitUntil('機器が stop を受け取る', () => host.hasLogSince(mark, '[cmd] stopped'))
    await expect(page.getByText('アラームが鳴っています')).toBeHidden()
    mark = host.mark()
    await host.advance(60)
    expect(host.beepsSince(mark)).toBe(0)
  })

  test('歩いている間は一時停止し、立ち止まると鳴り出す', async ({ page, setup }) => {
    const { host, ring } = await setup()
    await ring()
    await expect(page.getByText('静止中')).toBeVisible()

    let mark = host.mark()
    await startWalking(page)
    await expect(page.getByText('歩行中')).toBeVisible()
    await waitUntil('機器が pause を受け取る', () => host.hasLogSince(mark, '[cmd] paused'))

    // 機器の pause は 5 秒で切れるので、歩き続ける間は送り直される（2 秒ごと）
    mark = host.mark()
    await page.waitForTimeout(4_500)
    expect(host.logs.slice(mark).filter((l) => l.startsWith('[cmd] paused')).length).toBeGreaterThanOrEqual(2)

    // 歩いている間は鳴らない
    mark = host.mark()
    await host.advance(3)
    expect(host.beepsSince(mark)).toBe(0)

    // 立ち止まると送り直しが止まり、最後の pause の期限（5 秒）が切れたら鳴り出す
    await stopWalking(page)
    await expect(page.getByText('静止中')).toBeVisible()
    // 送り直しの間隔（2 秒）より長く待っても、もう pause は来ない。
    // 疑似ファームウェアの時計は実時間より速く進められるので、これを見ないと
    // 送り続けていても下の advance で期限が切れて鳴ってしまい、違いが出ない
    mark = host.mark()
    await page.waitForTimeout(2_500)
    expect(host.hasLogSince(mark, '[cmd] paused')).toBe(false)
    await host.advance(6)
    expect(host.beepsSince(mark)).toBeGreaterThan(0)
    // 歩いて止まっただけで、鳴動自体は続いている
    await expect(page.getByText('アラームが鳴っています')).toBeVisible()
  })

  test('歩行検知を有効にする地点に着くまでは、歩いても一時停止しない', async ({
    page,
    context,
    setup,
  }) => {
    const { host, ring } = await setup({ walkGate: GATE_POINT })
    await ring()
    await expect(page.getByText(/玄関.*で有効|玄関に着くと有効/).first()).toBeVisible()

    let mark = host.mark()
    await startWalking(page)
    // 歩行判定に足りる時間（3 歩 = 1.2 秒）と送り直しの間隔（2 秒）より長く待つ
    await page.waitForTimeout(4_000)
    expect(host.hasLogSince(mark, '[cmd] paused')).toBe(false)
    mark = host.mark()
    await host.advance(3)
    expect(host.beepsSince(mark)).toBe(3)

    // 地点に着くと歩行検知が有効になり、歩いていれば一時停止する
    mark = host.mark()
    await moveTo(context, GATE)
    await expect(page.getByText('歩行中')).toBeVisible()
    await waitUntil('機器が pause を受け取る', () => host.hasLogSince(mark, '[cmd] paused'))
    await stopWalking(page)
  })

  test('編集画面を開いたまま鳴り出すと、編集画面が閉じて停止画面になる', async ({
    page,
    setup,
  }) => {
    const { host, ring } = await setup()
    // 鳴る前に、アラームの編集画面を開いておく
    await page.getByRole('button', { name: /^7:00 月/ }).click()
    const editor = page.getByRole('dialog', { name: 'アラームを編集' })
    await expect(editor.getByRole('button', { name: '保存' })).toBeEnabled()

    const mark = host.mark()
    // 停止画面のボタンが押せることまで見る。編集画面が上に残っていると押せない
    // （Playwright のクリックは、押す位置で一番上にある要素が対象かを確かめる）
    await ring()
    await expect(editor).toBeHidden()
    await expect(page.getByText('静止中')).toBeVisible()

    // 編集画面から変更も削除も送られていない。鳴動は続いている
    // （known-issues.md の 4。機器は edit と delete で鳴動を止めてしまう）
    expect(host.hasLogSince(mark, '[cmd] edited')).toBe(false)
    expect(host.hasLogSince(mark, '[cmd] deleted')).toBe(false)
    const afterRing = host.mark()
    await host.advance(3)
    expect(host.beepsSince(afterRing)).toBe(3)
  })

  test('停止地点の地図を開いたまま鳴り出すと、地図が閉じて停止画面になる', async ({
    page,
    setup,
  }) => {
    const { ring } = await setup()
    await page.getByRole('link', { name: '停止' }).click()
    await page.getByRole('button', { name: `${GOAL_POINT.label} を地図で確認` }).click()
    const map = page.getByRole('dialog', { name: GOAL_POINT.label })
    await expect(map).toBeVisible()

    await ring()
    await expect(map).toBeHidden()
    await expect(page.getByText('静止中')).toBeVisible()
  })
})
