# Laravel Go

サーバーと画面の土台。2026-12 公開のベータで、エージェントの学習データに無い。**API は公式ドキュメントと `go doc` で確かめ、Laravel（PHP）の記憶から推測しない。**

## 使っている版

| もの                     | 版      | 真実源                         |
| ------------------------ | ------- | ------------------------------ |
| フレームワーク           | v0.3.0  | `go.mod` の `go.laravel.com`   |
| 雛形（`laravel/go`）     | v0.2.0  | 取り込んだ時点の版             |
| Go                       | 1.27.5 以上 | `go.mod` の `go` 行（足りなければ `GOTOOLCHAIN=auto` が取ってくる） |
| 画面                     | Inertia v3・React 19・Tailwind v4・Vite Plus | `package.json` |

雛形は `laravel new` を使わずに取り込んだ（npm → pnpm と SQLite への切り替えを最初に入れるため）。雛形のライセンスは `licenses/laravel-go-skeleton.md`。

## 調べ方

1. `.claude/skills/` の雛形の skill（`writing-laravel-go-apps` ほか8本）。触る分野の skill を先に読む
2. 公式ドキュメント（`https://laravel.com/go/docs/0.x/<ページ>.md` で Markdown が読める）
3. `go doc go.laravel.com/<パッケージ>`・`go doc go.laravel.com/<パッケージ>.<名前>`。ソースはモジュールのキャッシュ（`go env GOMODCACHE`）の下

## 詰まった点

- **パッケージマネージャー。** 雛形は npm。`pnpm import` で `package-lock.json` から `pnpm-lock.yaml` を作り、`vite` の上書き（Vite Plus の core）は `pnpm-workspace.yaml` の `overrides` に移した。
- **DB。** 雛形の既定は PostgreSQL。`bootstrap/app.go` の `Drivers` を `sqlite.Driver` にし、`DATABASE_URL=sqlite:storage/database.sqlite` にした。
- **テストの DB。** `laraveltest` は `DATABASE_URL` が無いと `RefreshDatabase` で落ちる。`tests/tests.go` で `sqlite::memory:` を渡している。
- **SQLite の行ロック。** `LockForUpdate` は SQLite では何もしない。早押しの受付の並べ方を行ロックに頼らない（`architecture.md`）。
- **WebSocket。** Reverb 互換のサーバーは別のプロセス（`go run . reverb:start`。`pnpm dev` が一緒に起こす）。配信はキューを通るので、アプリ・キューのワーカー・WebSocket のサーバーの3つが要る。`.env` の `BROADCAST_CONNECTION=reverb` で有効になる（雛形の既定は `log`）。
- **`log`・`discard` では private のチャンネルを購読できない。** 認可の関数が通しても、署名できる接続が無いので `POST /broadcasting/auth` が 403 を返す。テストでチャンネルの認可を確かめるときは、そのテストだけ `BROADCAST_CONNECTION=reverb` と `REVERB_*` のダミーを渡す（`tests/feature/broadcasts_test.go` の `reverb()`）。
- **WebSocket の資格情報。** `REVERB_APP_ID`・`REVERB_APP_KEY`・`REVERB_APP_SECRET` が1つでも空だと `reverb:start` が起きない。`pnpm env:init` が空のものを乱数で埋める。
- **キューのワーカーは空いていると 3 秒眠る（`queue:work --sleep`。秒の整数）。** キューを通る配信は、届くまで最大でその秒数かかる。すぐ届けたい出来事は `BroadcastNow() bool` で真を返す（送信がリクエストの中で走り、失敗は `event.Dispatch` の戻り値に出る。待つのは最大 10 秒なので、呼ぶ側の `ctx` に期限を付ける）。手元のワーカーは `--sleep=1` で起こしている。
- **配信のテスト。** `broadcasttest.New(client)` が、送るはずだった配信を記録する（`Channels`・`Payload()`・`Queued`）。`tests.New`（1本のトランザクション）の中でも記録される。`BroadcastProps` の値は `Payload()["__inertia"]["props"]` に入る。
- **live props。** `inertia.Live(値, 出来事)` を付けた props は、画面が出来事のチャンネルを購読し、出来事の `BroadcastProps` に同じ名前の値があればその場で差し替え、無ければその props だけ読み直す。繋ぎ直した後は live の props を全部読み直す。画面側は `createInertiaApp({ live: echo() })`（`@inertiajs/react/echo`。Inertia のクライアント 3.11 以上）と `configureEcho`。ページが持つ購読の一覧は、テストでは `response.Reload().JSON[T]()` の `liveProps` で読める。
- **Echo の繋ぎ先は Vite の env で決まる。** `VITE_REVERB_APP_KEY`・`VITE_REVERB_PORT`・`VITE_REVERB_SCHEME`（と `VITE_REVERB_HOST`）はビルドのときに画面へ焼き込まれる。Docker でビルドするときは build arg で渡す。
- **チャンネルの認可と CSRF。** Echo は `POST /broadcasting/auth` に Cookie の `XSRF-TOKEN` を使わず、`<meta name="csrf-token">` の値を `X-CSRF-TOKEN` で送る。`localhost` と HTTPS ではブラウザが `Sec-Fetch-Site` を付けるのでトークン無しでも通るが、LAN のアドレスに平文の HTTP で繋ぐスマホでは付かず、meta が無いと 403 で購読できない。CSRF による拒否は応答の `X-CSRF-Error: token-mismatch` で認可の失敗と見分ける。`resources/views/app.html` に `{{csrfToken}}` の meta を置いている。
- **Docker の画面のビルド。** `compose.yaml` の `build.args` が `VITE_REVERB_APP_KEY`（`REVERB_APP_KEY` と同じ値）・`VITE_REVERB_PORT`（WebSocket の公開ポート）・`VITE_REVERB_SCHEME` を渡す。値を変えたら `--build` で作り直す。
- **切れた接続に気づくまで。** pusher-js は既定で 30 秒黙ってから ping を送り、さらに 30 秒待つ。`configureEcho` に `activityTimeout`・`pongTimeout` を渡して縮めている（`resources/js/app.tsx`）。
- **Vite の監視の除外。** `server.watch.ignored` に `**/.claude/worktrees/**` と書くと、worktree の中で起こした dev サーバーが自分のファイル全部を見なくなる（直しても画面が変わらない）。作業場所から見た位置で書く。
- **待受ポート。** アプリは `SERVER_HOST`・`SERVER_PORT`（既定 127.0.0.1:8000）、WebSocket は `REVERB_SERVER_HOST`・`REVERB_SERVER_PORT`（既定 0.0.0.0:8080）、画面が繋ぐ先は `REVERB_HOST`・`REVERB_PORT`。worktree ごとの割り当ては `worktree.md`。
- **手元のブラウザで開くときは `127.0.0.1`。** アプリは既定で IPv4 の `127.0.0.1` だけで待ち受ける。`localhost` は IPv6（`::1`）が先に引かれることがあり、同じ番号のポートを別のプロセスが IPv6 で持っていると、そちらの 404 が返る（アプリのログには何も出ない）。
- **ブランチを取り込んで依存が増えたら `pnpm install`。** 入れ忘れると `pnpm check` が「モジュールが見つからない」で落ちる。配信の設定（`REVERB_*`）が増えたときは `pnpm env:init` も流す。
- **アプリの鍵。** `go run . key:generate` は `.env` の `APP_KEY` に直接書く（`--show` は値を画面に出すので使わない）。
- **画面の資産。** Vite のビルド結果はバイナリに埋め込まれない。本番の形では `public/build/` を一緒に置く。
- **production のホストの検査。** `APP_ENV=production`（未設定も同じ）では、`APP_URL` のホスト以外への要求に 400 を返す（`/up` は別）。Docker で動かす形はこれに当たる（`architecture.md`）。
- **配信の設定と秘密。** `BROADCAST_CONNECTION=reverb` で `REVERB_APP_KEY`・`REVERB_APP_SECRET` が空だと、アプリの設定を読むコマンド（`key:generate` も）が起きずに終わる。`reverb:start` は `REVERB_APP_ID` も要る。
- **マイグレーション。** Go の関数で書き、前にしか進めない（戻す関数を持たない）。直すときは新しいマイグレーションを足す。
- **リスナーの登録。** 製品用のリスナーを追加するときは `bootstrap.Options` の `Listeners` に登録し、発火を検証する。
- **テストの応答の型。** `client.Get`・`client.Post` が返すのは `laraveltest` ではなく `go.laravel.com/webtest` の `*webtest.Response`。テストの補助関数の戻り値に書くときはこちらを import する。
- **`AssertInertia` は画面のファイルも見る。** `resources/js/pages/` に同じ名前のファイルが無いと落ちる。ハンドラーとテストだけ先に書くと、画面を置くまで通らない。
- **文字数の数え方。** `rule.Max` は文字列を Unicode の文字（コードポイント）で数える。HTML の `maxlength` は UTF-16 の単位で数える（絵文字は2）ので、入力欄に `maxlength` を付けると上限が食い違い、貼り付けも黙って切られる。画面では `Array.from(値).length` で数えて見た目で知らせる。
- **入力の空白。** 全角の空白も含めて前後の空白は `TrimStrings` が除き、空になった値は `ConvertEmptyStrings` が `nil` にする。空白だけの入力は `rule.Required` で落ちる。
- **テストは1本のトランザクションの中。** `RefreshDatabase` のテストでは、リクエストも `client.Context()` も同じトランザクションを使い、文は1つずつ流れる。ゴルーチンから並行に呼んでも、1文だけの処理はエラーにならず順番に流れる（`-race` でも通る）。ゴルーチンの中で `db.Transaction` を呼ぶと、同じ `ctx` のままでは `db.ErrSavepointOpen` で落ちる（`go doc go.laravel.com/db.Concurrent` は、ゴルーチンには `db.Concurrent(ctx)` を渡せと書いている。こちらは試していない）。
- **同時のリクエストを DB で本当に競わせるテスト。** 上の理由で、`tests.New` では競わない。`tests.NewWithoutSharedTransaction`（`RefreshDatabase` を外し、テストごとの一時ファイルの SQLite に `client.Command("migrate --force")`）を使うと、リクエストごとに接続プールの別の接続を使う。`NewBrowser()` で作った端末ごとのクライアントは、ゴルーチンから同時に `Post` してよい。
- **ゴルーチンの中でアサーションを呼ばない。** `AssertOK`・`Prop` などは失敗するとテストを止める（`t.Fatal` と同じで、テストのゴルーチンの外から呼べない）。ゴルーチンでは応答を集めるだけにし、待ち合わせた後で確かめる。
- **列を足すマイグレーション。** SQLite は外部キーつきの列を足せないので、`schema.Alter` がテーブルを作り直す（行と索引は残る）。列名が相手のテーブル名と合わない外部キーは `.Nullable().References("participants")` の順で書く（`References` の後に列の修飾は付けられない）。
- **数値の入力。** `int64` のフィールドに数字でない値・空の値が来ると、型の検査がその項目の検証エラーにする（`integer` のルールは要らない）。
