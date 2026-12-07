# e2e: アプリと疑似ファームウェアを MQTT でつなぐテスト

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

## 版の組み合わせ

古い版のアプリやファームウェアとの組み合わせ（testing.md の保証5）はまだ確かめていない。
リリースのタグができてから、タグからビルドした疑似ファームウェアで同じシナリオを実行する。
