# アプリと機器の共通テストケース

edge-contract.json は、アプリが機器に送るコマンドと、機器が返す電文の組を、言語に依存しない形で書いたもの。同じケースを2か所で実行し、疑似機器と実機のロジックが同じ動作をすることを確かめる。

| 実行する場所 | 相手 | 実行方法 |
| --- | --- | --- |
| onealarm-app | src/lib/edge/fake-edge.ts | `npm run test`。src/lib/edge/contract.test.ts |
| onealarm-fw | main/src/core/alarm_core.cpp | test/contract_test.cpp。CIはこのリポジトリのmainを取得して実行する |

どちらか一方だけが通る状態にしない。電文を変えるときは、先にこのファイルを直し、両方のリポジトリの実装を合わせる。

## ファイルの形式

```json
{
  "cases": [
    {
      "name": "ケースの名前",
      "given": { "alarms": [], "ringing_ids": [] },
      "steps": [
        { "send": { "type": "list" }, "expect": [{ "topic": "alarms", "payload": [] }] }
      ]
    }
  ]
}
```

- `given.alarms`: 開始時に機器が持つアラーム。項目は機器が返す一覧の電文と同じ
- `given.ringing_ids`: 開始時に鳴動しているアラームのID。省略すると鳴動していない
- 開始時の機器の時刻は2026-12-07(月)06:00 JST
- `steps` は上から順に実行する。1つの手順には次のどれか1つを書く
  - `send`: コマンドを送る。JSONの値で書く
  - `send_raw`: コマンドのトピックに文字列をそのまま送る。不正な電文の確認に使う
  - `wait_ms`: 機器の時刻を進める
- `send` と `send_raw` には `expect` を必ず書く。その手順で機器が送った電文の全部を、送った順に並べる。何も送らないなら `[]`
  - `topic`: `alarms`、`status`、`ringing_status` のどれか
  - `payload`: 電文のJSON。オブジェクトの項目の順番は問わない。配列の順番は問う。項目の過不足は失敗にする
- `"${名前}"` という文字列は変数として扱う。`expect` で最初に現れたときにその位置の文字列を覚え、以降の `expect` と `send` では覚えた値に置き換える。機器が採番するアラームのIDに使う

## 対象にしないもの

- 鳴動中に機器が1秒ごとに送る鳴動状態。時刻の経過で起きる動作で、層3で扱う
- verify_nfc。アプリはNFCを使わず、送らない
