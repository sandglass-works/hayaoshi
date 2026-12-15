# hayaoshi

集まりで、各自のスマホを早押しボタンにするサービス。

- 司会者が部屋を作り、画面に QR コードを映す
- 参加者は QR コードを読み、ニックネームだけで入る
- 司会者が口頭で出題し、最初に押した1人が全員の画面に出る。司会者が次の問題へ進める

二台がほぼ同時に押した場合や、前の問題への押下が遅れて届いた場合でも、1つの問題の勝者はちょうど1人になるように受け付ける（[構成](docs/architecture.md#早押しの受付)）。

## 技術

- サーバー: Laravel Go（Go）。DB は SQLite、全員の画面への通知は同梱の WebSocket（Reverb 互換）
- 画面: Inertia ＋ React ＋ TypeScript ＋ Tailwind CSS（Vite Plus）

## 手元で動かす

要るもの: Go 1.27.5 以上（`go.mod`）、Node 26.15.0（`.nvmrc`）、pnpm（`package.json` の `packageManager`）。

```bash
pnpm install
pnpm env:init          # .env を .env.example から作り、APP_KEY を入れる
go run . migrate       # storage/database.sqlite を作る
pnpm dev               # アプリ・キュー・Vite（http://localhost:8000）
```

手元で全工程を確かめるなら `pnpm gate`（型・lint・ビルド・テスト・`go vet`・`gofmt`・Docker のイメージのビルドを CI と同じ順で回す。任意で、PR では CI が必ず回す）。

## Docker で動かす

要るもの: Docker（Compose 付き）だけ。

```bash
docker compose up --build     # http://localhost:8000
docker compose down           # 止める。部屋のデータは残る
docker compose down -v        # データごと消す
```

アプリ・キューのワーカー・WebSocket のサーバーが起き、SQLite のファイルはボリュームに残る。アプリの鍵は最初の起動で作られるので、`.env` は無くても動く。

- **ポートを変える。** `.env` の `SERVER_PORT`（アプリ）と `REVERB_SERVER_PORT`（WebSocket）が公開ポートになる。無ければ 8000 と 8080。
- **スマホから入る。** `.env` の `APP_URL` を、このマシンの LAN のアドレス（例 `http://192.168.0.10:8000`）にして起こし直し、司会者もそのアドレスで開く。QR コードは開いたアドレスで作られる。`APP_URL` に書いたホスト以外からの要求には応えない。

### 共有 LAN で HTTPS を使う

会場から名前解決できるホストと、参加端末のブラウザが信頼する証明書チェーン、その秘密鍵を用意する。証明書と鍵の PEM ファイルは、Docker のビルド対象になるリポジトリの外に置く。

以下の環境変数をシェルで設定する。ホスト名とファイルのパスは会場のものに合わせる。

```sh
export TLS_HOST=quiz.example.com
export TLS_CERT_FILE=/path/to/fullchain.pem
export TLS_KEY_FILE=/path/to/privkey.pem
export TLS_PORT=443
docker compose -f compose.yaml -f compose.tls.yaml up --build -d
```

司会者が `https://quiz.example.com` で部屋を作ると、参加者の QR と WebSocket も同じ入口を使う。443 以外のポートを使う場合は、司会者が開く URL にもその番号を付ける。停止は同じシェルで `docker compose -f compose.yaml -f compose.tls.yaml down`。会場用の Docker ネットワークが既存ネットワークと重なる場合は、空いている `TLS_SUBNET` と、その範囲内にあるプロキシの固定 IPv4 アドレス `TLS_PROXY_IP` を指定する。

### セッション暗号化を有効にする既存環境の更新

旧版からの切り替えは開催後に行う。部屋とニックネームは SQLite に残り、司会者は元の司会者用リンクで再入室できる。参加者は次の開催用に作った部屋で、改めてニックネームを入力する。手元で Go を直接起動する既存環境は `SESSION_ENCRYPT=true` に更新する。

旧版が残したセッションと更新前のバックアップには司会者用リンクが含まれる場合がある。開催終了後、サービスを停止して、当該環境の SQLite で `DELETE FROM sessions` を実行してから更新する。新しいバックアップは暗号化切り替え後に取り、以前のバックアップはアクセスを制限した上で保持期限に従って破棄する。

### 開催が終わった部屋を片づける

運営者は参加コードで対象を照合し、表示された部屋 ID と参加人数を確認する。

```bash
docker compose exec app ./app room:close --code=123456
docker compose exec app ./app room:close --room=42 --confirm
```

確定するとその部屋と参加者のニックネームが消え、司会者用リンクは失効する。以前の QR は破棄する。6 桁の参加コードは、将来別の部屋で再利用されることがある。

## 開発の決まり

- 進め方とエージェント向けの決まりは [CLAUDE.md](CLAUDE.md)、理由と仕組みは [docs/](docs/README.md)
- 雛形は Laravel Go の公式の雛形から取り込んだ（[ライセンス](docs/licenses/laravel-go-skeleton.md)）
