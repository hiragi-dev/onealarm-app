import path from 'node:path'

import { Duration, Effect, Exit, Scope, SubscriptionRef } from 'effect'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { makeEdgeClient, type EdgeClient, type EdgeState } from '@/lib/edge/client'
import { makeMqttTransport } from '@/lib/edge/mqtt-transport'
import type { AlarmInput } from '@/lib/edge/protocol'

import {
  Broker,
  EdgeHost,
  MON_0659_JST,
  makeTempDir,
  waitUntil,
} from './harness'

/**
 * 層3: アプリの EdgeClient と mqtt-transport を、PC 上の mosquitto を介して
 * 疑似ファームウェア（実機と同じ alarm_core.cpp）につなぐ。testing.md の保証の 1、2、3、6 を確かめる。
 *
 * fake-edge.ts を相手にする client.test.ts と違い、ここでは電文の形、返事の有無、
 * 再接続の流れを、実機のロジックと本物の MQTT で通す。時計は疑似ファームウェア側だけを早送りし、
 * アプリ側は実時間で動く（返事待ちや再接続はそのまま待つ）。
 */

const MON_0700: AlarmInput = {
  time: '07:00',
  daysOfWeek: ['Mon'],
  isEnabled: true,
  stopMethodId: null,
  walkUnlockPointId: null,
}

const MON_0800: AlarmInput = { ...MON_0700, time: '08:00' }

let dir: string
let broker: Broker

beforeAll(async () => {
  dir = makeTempDir()
  broker = await Broker.create(dir)
  await broker.start()
})

afterAll(async () => {
  await broker.stop()
})

type App = {
  readonly client: EdgeClient
  readonly read: () => Promise<EdgeState>
}

const scopes: Scope.CloseableScope[] = []
const hosts: EdgeHost[] = []

afterEach(async () => {
  for (const scope of scopes.splice(0)) await Effect.runPromise(Scope.close(scope, Exit.void))
  for (const host of hosts.splice(0)) await host.kill()
})

let seq = 0

/** テストごとに別の機器 ID と保存ファイルを使い、前のテストの電文や状態を持ち込まない */
async function startHost(): Promise<EdgeHost> {
  seq += 1
  const host = new EdgeHost(broker, `onealarm-e2e-${seq}`, path.join(dir, `state-${seq}.json`))
  hosts.push(host)
  await host.start()
  await host.syncTime(MON_0659_JST)
  return host
}

/** アプリと同じ組み立てで接続する。問い合わせの間隔だけ、待ち時間を減らすため短くする */
async function connectApp(host: EdgeHost): Promise<App> {
  const scope = Effect.runSync(Scope.make())
  scopes.push(scope)
  const client = await Effect.runPromise(
    Effect.gen(function* () {
      const transport = yield* makeMqttTransport({
        brokerUrl: broker.wsUrl,
        username: '',
        password: '',
      })
      return yield* makeEdgeClient(transport, {
        deviceId: host.deviceId,
        pollInterval: Duration.millis(500),
      })
    }).pipe(Scope.extend(scope)),
  )
  await Effect.runPromise(client.connect)
  return { client, read: () => Effect.runPromise(SubscriptionRef.get(client.state)) }
}

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

async function waitRinging(app: App, ids: string[]): Promise<void> {
  await waitUntil(`アプリに鳴動中 ${ids.join(',')} が届く`, async () => {
    const ringing = (await app.read()).ringing
    return ringing?.isRinging === true && ids.every((id) => ringing.ringingIds.includes(id))
  })
}

async function waitNotRinging(app: App): Promise<void> {
  await waitUntil('アプリに鳴動していないことが届く', async () => {
    const ringing = (await app.read()).ringing
    return ringing !== null && !ringing.isRinging
  })
}

describe('層3: アプリと疑似ファームウェアを MQTT でつなぐ', () => {
  it('設定した時刻に鳴り、一時停止の期限で戻り、stop で止まる', async () => {
    const host = await startHost()
    const app = await connectApp(host)

    const id = await run(app.client.addAlarm(MON_0700))
    expect(id).not.toBeNull()
    expect((await app.read()).alarms.map((a) => a.time)).toEqual(['07:00'])

    // 06:59:59。まだ鳴らない
    let mark = host.mark()
    await host.advance(59)
    expect(host.beepsSince(mark)).toBe(0)
    await waitNotRinging(app)

    // 07:00:00 に鳴る
    mark = host.mark()
    await host.advance(1)
    expect(host.hasLogSince(mark, '[ring]')).toBe(true)
    expect(host.beepsSince(mark)).toBe(1)
    await waitRinging(app, [id!])

    // 鳴動中にほかのアラームを追加しても止まらない（保証 2）
    await run(app.client.addAlarm(MON_0800))
    mark = host.mark()
    await host.advance(2)
    expect(host.beepsSince(mark)).toBe(2)

    // 5 秒の一時停止。期限までは鳴らず、期限が来たら鳴動が戻る
    mark = host.mark()
    await run(app.client.pauseRinging(5_000))
    await waitUntil('機器が pause を受け取る', () => host.hasLogSince(mark, '[cmd] paused'))
    mark = host.mark()
    await host.advance(4)
    expect(host.beepsSince(mark)).toBe(0)
    mark = host.mark()
    await host.advance(2)
    expect(host.beepsSince(mark)).toBeGreaterThan(0)

    // 停止地点に着いたときにアプリが送る stop で止まる
    await run(app.client.stopRinging)
    await waitNotRinging(app)
    mark = host.mark()
    await host.advance(60)
    expect(host.beepsSince(mark)).toBe(0)
  })

  it('ブローカーが止まっていても時刻に鳴り、つながり直したら止められる', async () => {
    const host = await startHost()
    const app = await connectApp(host)
    const id = await run(app.client.addAlarm(MON_0700))

    await broker.stop()
    await waitUntil('アプリがブローカーとの切断に気づく', async () => {
      return (await app.read()).broker === 'disconnected'
    })

    // 通信が切れていても機器だけで鳴る（保証 1）
    const mark = host.mark()
    await host.advance(60)
    expect(host.hasLogSince(mark, '[ring]')).toBe(true)

    // ブローカーが戻ると、アプリと機器がそれぞれつながり直し、鳴動中であることが届く
    await broker.start()
    await waitUntil(
      'アプリがつながり直す',
      async () => (await app.read()).broker === 'connected',
      20_000,
    )
    await waitRinging(app, [id!])

    // つながり直した後も止められる（保証 3）
    await run(app.client.stopRinging)
    await waitNotRinging(app)
    const afterStop = host.mark()
    await host.advance(10)
    expect(host.beepsSince(afterStop)).toBe(0)
  })

  it('鳴動中に再起動しても、5 分以内なら鳴動を再開してアプリから止められる', async () => {
    const host = await startHost()
    const app = await connectApp(host)
    const id = await run(app.client.addAlarm(MON_0700))
    await host.advance(60)
    await waitRinging(app, [id!])

    // 電源が切れ、1 分後に起動して時刻同期した
    await host.kill()
    await host.start()
    const mark = host.mark()
    await host.syncTime(host.now + 60)
    await host.advance(1)
    expect(host.hasLogSince(mark, '[boot]')).toBe(true)
    expect(host.beepsSince(mark)).toBe(1)
    await waitRinging(app, [id!])

    await run(app.client.stopRinging)
    await waitNotRinging(app)
  })

  it('鳴動中に再起動して 5 分を過ぎていたら、鳴動を再開しない', async () => {
    const host = await startHost()
    const app = await connectApp(host)
    const id = await run(app.client.addAlarm(MON_0700))
    await host.advance(60)
    await waitRinging(app, [id!])

    await host.kill()
    await host.start()
    const mark = host.mark()
    // 鳴動を始めた 07:00:00 から 5 分 1 秒後
    await host.syncTime(host.now + 301)
    await host.advance(1)
    expect(host.beepsSince(mark)).toBe(0)
    await waitNotRinging(app)
    // アラーム自体は残り、次の予定に回る
    expect((await app.read()).alarms.map((a) => a.id)).toEqual([id])
  })
})
