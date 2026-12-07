import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

/**
 * 層3のテストの道具。PC 上の mosquitto と、onealarm-fw の疑似ファームウェア（host/edge_host）を
 * 起動して操作する。疑似ファームウェアは alarm_core.cpp を実機と同じまま使い、
 * 時計は標準入力で動かす（onealarm-fw の host/edge_host.cpp の先頭を参照）。
 */

/** 疑似ファームウェアの場所。既定は隣に置いた onealarm-fw のビルド結果 */
export const EDGE_HOST_BIN =
  process.env.EDGE_HOST_BIN ??
  path.resolve(import.meta.dirname, '../../onealarm-fw/host/build/edge_host')

function findMosquitto(): string {
  if (process.env.MOSQUITTO) return process.env.MOSQUITTO
  const candidates = ['/opt/homebrew/sbin/mosquitto', '/usr/local/sbin/mosquitto', '/usr/sbin/mosquitto']
  const found = candidates.find((p) => fs.existsSync(p))
  if (found) return found
  const which = spawnSync('which', ['mosquitto'], { encoding: 'utf8' })
  if (which.status === 0) return which.stdout.trim()
  throw new Error('mosquitto がない。Mac は brew install mosquitto、Ubuntu は apt install mosquitto')
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })
}

async function waitForPort(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = net.connect(port, '127.0.0.1')
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('error', () => resolve(false))
    })
    if (ok) return
    await sleep(50)
  }
  throw new Error(`port ${port} が開かない`)
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 条件が成り立つまで待つ。成り立たなければ、何を待っていたかを添えて失敗させる */
export async function waitUntil(
  what: string,
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await sleep(50)
  }
  throw new Error(`${timeoutMs}ms 待っても成り立たない: ${what}`)
}

export function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'onealarm-e2e-'))
}

/**
 * PC 上の mosquitto。アプリは本番と同じく WebSocket で、疑似ファームウェアは実機と同じく
 * TCP でつなぐ。止めて同じポートで起動し直せるので、ブローカーの再起動を再現できる
 */
export class Broker {
  readonly tcpPort: number
  readonly wsPort: number
  private proc: ChildProcessWithoutNullStreams | null = null
  private readonly conf: string
  private readonly log: string

  private constructor(tcpPort: number, wsPort: number, dir: string) {
    this.tcpPort = tcpPort
    this.wsPort = wsPort
    this.conf = path.join(dir, 'mosquitto.conf')
    this.log = path.join(dir, 'mosquitto.log')
    fs.writeFileSync(
      this.conf,
      [
        `listener ${tcpPort} 127.0.0.1`,
        'allow_anonymous true',
        `listener ${wsPort} 127.0.0.1`,
        'protocol websockets',
        '',
      ].join('\n'),
    )
  }

  static async create(dir: string): Promise<Broker> {
    return new Broker(await freePort(), await freePort(), dir)
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${this.wsPort}`
  }

  async start(): Promise<void> {
    const out = fs.openSync(this.log, 'a')
    this.proc = spawn(findMosquitto(), ['-c', this.conf, '-v'], {
      stdio: ['pipe', out, out],
    }) as unknown as ChildProcessWithoutNullStreams
    try {
      await waitForPort(this.tcpPort, 5_000)
      await waitForPort(this.wsPort, 5_000)
    } catch (error) {
      // 設定や環境の違いで起動に失敗したとき、理由は mosquitto のログにしか出ない
      const log = fs.existsSync(this.log) ? fs.readFileSync(this.log, 'utf8') : '(ログなし)'
      throw new Error(`mosquitto が待ち受けを始めない\n${log}`, { cause: error })
    }
  }

  async stop(): Promise<void> {
    const proc = this.proc
    if (!proc || proc.exitCode !== null) return
    await new Promise<void>((resolve) => {
      proc.once('exit', () => resolve())
      proc.kill('SIGTERM')
    })
    this.proc = null
  }
}

/** 2026-12-07(月) 06:59:00 JST。疑似ファームウェアは JST で動く */
export const MON_0659_JST = Date.UTC(2026, 11, 6, 21, 59, 0) / 1000

/**
 * 疑似ファームウェア。標準出力の "ok" と "event ..." で応答を、標準エラー出力で
 * ロジックのログ（[ring]、[cmd] ...、鳴らした音の [beep]）を受け取る。
 * 再起動は、プロセスを止めて同じ保存ファイルで起動し直して再現する
 */
export class EdgeHost {
  private proc: ChildProcessWithoutNullStreams | null = null
  private okWaiters: Array<() => void> = []
  /** 起動し直しても消さない。マークからの差分で「この間に鳴ったか」を見る */
  readonly logs: string[] = []
  readonly events: string[] = []
  /** 疑似の壁時計。再起動後も続きから始める */
  now = 0

  readonly deviceId: string
  private readonly broker: Broker
  private readonly statePath: string

  constructor(broker: Broker, deviceId: string, statePath: string) {
    this.broker = broker
    this.deviceId = deviceId
    this.statePath = statePath
  }

  /** 起動し、ブローカーにつながるのを待つ。時刻はまだ同期していない */
  async start(): Promise<void> {
    const proc = spawn(EDGE_HOST_BIN, [
      '--port',
      String(this.broker.tcpPort),
      '--device-id',
      this.deviceId,
      '--state',
      this.statePath,
    ])
    this.proc = proc
    readline.createInterface({ input: proc.stdout }).on('line', (line) => {
      if (line === 'ok') this.okWaiters.shift()?.()
      else this.events.push(line)
    })
    readline.createInterface({ input: proc.stderr }).on('line', (line) => this.logs.push(line))
    const mark = this.events.length
    await waitUntil('疑似ファームウェアがブローカーにつながる', () =>
      this.events.slice(mark).includes('event connected'),
    )
  }

  /** 電源が切れたのと同じく、保存の機会を与えずに止める */
  async kill(): Promise<void> {
    const proc = this.proc
    if (!proc || proc.exitCode !== null) return
    await new Promise<void>((resolve) => {
      proc.once('exit', () => resolve())
      proc.kill('SIGKILL')
    })
    this.proc = null
    this.okWaiters = []
  }

  private command(line: string): Promise<void> {
    const proc = this.proc
    if (!proc) throw new Error('疑似ファームウェアが起動していない')
    return new Promise((resolve) => {
      this.okWaiters.push(resolve)
      proc.stdin.write(`${line}\n`)
    })
  }

  /** 時刻同期が済んだ状態にする */
  async syncTime(epoch: number): Promise<void> {
    this.now = epoch
    await this.command(`time ${epoch}`)
  }

  /** 時計を進める。1秒ごとに実機の loop() と同じ処理が走る */
  async advance(seconds: number): Promise<void> {
    this.now += seconds
    await this.command(`advance ${seconds}`)
  }

  mark(): number {
    return this.logs.length
  }

  /** マーク以降に鳴らした音の回数。実機ではスピーカーのビープに当たる */
  beepsSince(mark: number): number {
    return this.logs.slice(mark).filter((l) => l.startsWith('[beep]')).length
  }

  hasLogSince(mark: number, prefix: string): boolean {
    return this.logs.slice(mark).some((l) => l.startsWith(prefix))
  }
}
