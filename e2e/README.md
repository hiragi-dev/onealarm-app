# e2e: アプリと疑似ファームウェアをつなぐテスト

層3（このフォルダの `*.e2e.test.ts`）と層4（`ui/`）の 2 つがある。どちらも onealarm-fw の
疑似ファームウェアと mosquitto を使う。

## 層3: MQTT でつなぐ

testing.md の層3。アプリの EdgeClient と mqtt-transport を、PC 上の mosquitto を介して
onealarm-fw の疑似ファームウェア（host/edge_host）につなぐ。疑似ファームウェアは実機と同じ
alarm_core.cpp を使い、時計だけを標準入力で早送りする。

## 実行

onealarm-fw を隣に置き、疑似ファームウェアをビルドしてから実行する。

```
brew install mosquitto   # Ubuntu は apt install mosquitto libmosquitto-dev
cd ~/workspace/onealarm-fw && cmake -S host -B host/build && cmake --build host/build -j
cd ~/workspace/onealarm-app && npm run test:e2e
```

- 疑似ファームウェアの場所は既定で `../onealarm-fw/host/build/edge_host`。別の場所なら `EDGE_HOST_BIN` で渡す
- mosquitto はテストが空いているポートで起動し、終わったら止める。普段動かしている mosquitto とはぶつからない
- 1 回の実行は 5 秒ほど。ブローカーを止めて再接続を待つ場面があるため

## ファイル

- edge.e2e.test.ts: シナリオ。時刻に鳴る、一時停止の期限で戻る、stop で止まる、ブローカーが止まっても鳴り再接続後に止められる、鳴動中の再起動
- harness.ts: mosquitto と疑似ファームウェアの起動と操作。疑似ファームウェアが鳴らした音は標準エラー出力の `[beep]` で数える

## 層4: 画面から通す（ui/）

testing.md の層4。本番ビルドを `vite preview` で配信し、Playwright の Chromium
（Pixel 7 の画面幅）で操作して、同じ疑似ファームウェアまで通す。

```
npx playwright install chromium   # 初回だけ
npm run test:ui
```

- 開発用のサーバーではなく本番ビルドを使う。強制停止などの開発用の操作が本番に無いことも確かめるため
- 接続設定・停止地点・歩行検知を有効にする地点は localStorage に、アラームは疑似ファームウェアの保存ファイルに、テストが直接置く。画面からは入れない
- 現在地は Playwright の位置情報の偽装で動かす。加速度センサーは `devicemotion` のイベントを送り込む
- アプリは wss:// しか受け付けないので、mosquitto はテストが作る自己署名の証明書で TLS 付きの WebSocket を開く
- 地図のタイルなど外のサーバーへの通信は止める
- 1 回の実行は 25 秒ほど（初回はビルドの分だけ長い）。手元では、起動済みの preview があれば使い回す
- 失敗したときの操作の記録は `test-results/`。`npx playwright show-trace <trace.zip>` で開く

シナリオ（ringing.ui.spec.ts）:

- 停止地点に着くまで止まらず、着いたら止まる。本番の鳴動画面に止めるボタンが無い
- 歩いている間は一時停止を送り直し、立ち止まると送らなくなって鳴り出す
- 歩行検知を有効にする地点に着くまでは、歩いても一時停止しない
- 編集画面や停止地点の地図を開いたまま鳴り出すと、それが閉じて停止画面を操作できる。変更も削除も機器へ届かない（known-issues.md の 4）

## 版の組み合わせ

古い版のアプリやファームウェアとの組み合わせ（testing.md の保証5）はまだ確かめていない。
リリースのタグができてから、タグからビルドした疑似ファームウェアで同じシナリオを実行する。
