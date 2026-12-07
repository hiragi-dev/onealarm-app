import { Chunk, Effect, Queue, Schema, TestClock, TestContext } from 'effect'
import { describe, expect, it } from 'vitest'

import contractJson from '../../../contract/edge-contract.json?raw'
import { makeFakeEdge } from '@/lib/edge/fake-edge'
import { AlarmsPayloadSchema, toAlarm, topicsFor } from '@/lib/edge/protocol'

/**
 * contract/edge-contract.json の共通テストケースを fake-edge.ts に対して実行する。
 *
 * 同じケースを onealarm-fw の test/contract_test.cpp が実機のロジックに対して実行する。
 * 両方が通れば、fake-edge.ts の電文と返事の有無が実機と一致している。
 * 形式は contract/README.md を参照。
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

type Expected = { readonly topic: string; readonly payload: Json }

type Step = {
  readonly send?: Json
  readonly send_raw?: string
  readonly wait_ms?: number
  readonly expect?: readonly Expected[]
}

type ContractCase = {
  readonly name: string
  readonly given?: { readonly alarms?: readonly Json[]; readonly ringing_ids?: readonly string[] }
  readonly steps: readonly Step[]
}

const CONTRACT = JSON.parse(contractJson) as { cases: readonly ContractCase[] }

const DEVICE_ID = 'onealarm-contract'
const TOPICS = topicsFor(DEVICE_ID)
const TOPIC_NAMES: Record<string, string> = {
  [TOPICS.alarms]: 'alarms',
  [TOPICS.status]: 'status',
  [TOPICS.ringingStatus]: 'ringing_status',
}

const VAR = /^\$\{(\w+)\}$/

/** "${名前}" を覚えた値に置き換える */
function substitute(value: Json, vars: Map<string, string>): Json {
  if (typeof value === 'string') {
    const m = VAR.exec(value)
    if (m && vars.has(m[1])) return vars.get(m[1]) as string
    return value
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, vars))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, vars)]))
  }
  return value
}

/**
 * expected と actual を比べ、違いがあればその場所を返す。一致すれば null。
 * まだ覚えていない "${名前}" は、actual の文字列を覚えて一致とみなす
 */
function match(expected: Json, actual: unknown, vars: Map<string, string>, at: string): string | null {
  if (typeof expected === 'string') {
    const m = VAR.exec(expected)
    if (m && !vars.has(m[1])) {
      if (typeof actual !== 'string') return `${at}: 文字列を期待したが ${JSON.stringify(actual)}`
      vars.set(m[1], actual)
      return null
    }
    const want = m ? vars.get(m[1]) : expected
    return actual === want ? null : `${at}: ${JSON.stringify(want)} を期待したが ${JSON.stringify(actual)}`
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      return `${at}: ${JSON.stringify(expected)} を期待したが ${JSON.stringify(actual)}`
    }
    for (let i = 0; i < expected.length; i++) {
      const err = match(expected[i], actual[i], vars, `${at}[${i}]`)
      if (err) return err
    }
    return null
  }
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) {
      return `${at}: オブジェクトを期待したが ${JSON.stringify(actual)}`
    }
    const got = actual as Record<string, unknown>
    const extra = Object.keys(got).filter((k) => !(k in expected))
    if (extra.length > 0) return `${at}: 余分な項目 ${extra.join(', ')}`
    for (const [k, v] of Object.entries(expected)) {
      if (!(k in got)) return `${at}.${k}: 項目がない`
      const err = match(v, got[k], vars, `${at}.${k}`)
      if (err) return err
    }
    return null
  }
  return actual === expected ? null : `${at}: ${JSON.stringify(expected)} を期待したが ${JSON.stringify(actual)}`
}

function runCase(c: ContractCase): Promise<void> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const alarms = Schema.decodeUnknownSync(AlarmsPayloadSchema)(c.given?.alarms ?? []).map(toAlarm)
      const ringingIds = [...(c.given?.ringing_ids ?? [])]
      const { transport } = yield* makeFakeEdge({
        deviceId: DEVICE_ID,
        alarms,
        ringing: { isRinging: ringingIds.length > 0, ringingIds },
      })
      yield* transport.connect
      for (const topic of Object.keys(TOPIC_NAMES)) yield* transport.subscribe(topic)
      // 接続イベントを読み飛ばす
      yield* Queue.takeAll(transport.events)

      const vars = new Map<string, string>()
      for (const [i, step] of c.steps.entries()) {
        if (step.wait_ms !== undefined) {
          yield* TestClock.adjust(step.wait_ms)
          continue
        }
        const payload =
          step.send_raw !== undefined ? step.send_raw : JSON.stringify(substitute(step.send ?? null, vars))
        yield* transport.publish(TOPICS.command, payload)

        const received = Chunk.toReadonlyArray(yield* Queue.takeAll(transport.events)).flatMap((e) =>
          e.kind === 'message'
            ? [{ topic: TOPIC_NAMES[e.topic] ?? e.topic, payload: JSON.parse(e.payload) as unknown }]
            : [],
        )
        const err = match(step.expect as unknown as Json, received, vars, `steps[${i}]`)
        expect(err, `${payload} への返事: ${JSON.stringify(received)}`).toBeNull()
      }
    }).pipe(Effect.scoped, Effect.provide(TestContext.TestContext)),
  )
}

describe('共通テストケース（contract/edge-contract.json）', () => {
  for (const c of CONTRACT.cases) {
    it(c.name, () => runCase(c))
  }
})
