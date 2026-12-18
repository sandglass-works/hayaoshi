# エージェントの歯止めと Codex への渡し方

Claude Code と Codex の両方で、同じ指示・skill・歯止めが効くようにしてある。決定は `CLAUDE.md`、手順は skill、ここは仕組みと理由。

## 歯止めの一覧

取り消せない操作と、全 worktree に効く操作を、2段で止める。

1. **`.claude/settings.json` の deny / ask**: 先頭一致で止める。Codex には `.codex/rules/claude-permissions.rules` に写してある。
2. **PreToolUse のフック（`.claude/hooks/`）**: コマンドを `unbash` で構文解析し、`&&` の後ろ・`$(…)` の中・`bash -c` の本文・`sudo` などの包みの中まで見て止める。先頭一致で書けない形はここが受け持つ。

| 止めるもの                                                                            | 理由                                                  | 置き場                                     |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------ |
| PR のマージ（`gh pr merge`・`gh api` のマージ系・merge queue へ入れる操作）と `main` への push | 入れてよいかの判断はエージェントから見えない          | settings の deny・`checks/merge.ts`        |
| `.env*` の読み書き（雛形の `.env.example` は通す）                                    | 秘密の値をエージェントの文脈に入れない                | settings の deny・`checks/secret-files.ts` |
| `git stash`・`git config` の書き込み・本体のクローンでのブランチ切り替え              | 全 worktree で共有している                            | `checks/shared-git.ts`                     |
| 名前一致の `pkill` / `killall`（自分の worktree に絞れていないもの）                  | 別の worktree や人の dev サーバーまで落とす           | `checks/local-cleanup.ts`                  |
| Docker のコンテナ・ボリュームを名前や ID で止める／消す／掃除する、本体での `docker compose down`、`-p` で別のプロジェクトを指す compose | Docker のデーモンはマシンに1つで、別の worktree や人のコンテナまで落とす | settings の deny・`checks/shared-docker.ts` |
| 重い判断（新しい依存・テーブル・層）を含むのに設計メモへのリンクが無い `gh pr create` | 人が後から判断を追えなくなる（`docs/design-memo.md`） | `checks/design-memo.ts`                    |
| issue・リポジトリ・リリースの削除、コメントの `--delete-last`、`rm -rf`               | 取り消せない                                          | settings の deny                           |
| `gh repo edit`（GitHub 側の設定）                                                     | 全員に効く。人がその場で判断する                      | settings の ask                            |

フックは判定できないとき（入力が壊れている・構文が解析できない）は何もせず通す。フックの故障で日常の作業が止まる方が害が大きく、最後の砦は settings の deny にある。
網羅はしていない（変数で名前を組み立てれば通る）。塞ぐのはうっかりの操作で、意図的な回避は指示書で禁じている。

もう1つ、フックは `.claude/rules/*.md` を、その `paths:` に当たるファイルを Write や Bash で触ったときにも載せる（Claude Code は Read したときにしか載せないため）。

メモリ（`~/.claude/projects/<名前>/memory/`）へ書く直前にも、置き場の確かめを載せる（`lib/memory.ts`。止めない）。
メモリ機能には「覚えたことはメモリへ」という組み込みの指示があり、「覚えておいて」と言われると skill `claude-config` を開く前にそちらへ書くため、指示書の文面だけでは守られない。
止めないのは、手元のパスや個人の好みはメモリが正しい置き場で、止めると正しい書き込みまで回り道になるため。

フックは1つの Node のプロセス（`pre-tool-use.ts`）にまとめてある。Bash を呼ぶたびに判定の数だけ Node を起こさないため。
動かす Node は `devEngines.runtime` で入る `node_modules/.bin/node`（`.claude/hooks/run.sh`）。

## Codex への渡し方

| Claude Code                        | Codex                                   | 渡し方                                                        |
| ---------------------------------- | --------------------------------------- | ------------------------------------------------------------- |
| `CLAUDE.md`                        | `AGENTS.md`                             | シンボリックリンク                                            |
| `.claude/skills/`                  | `.agents/skills/`                       | シンボリックリンク                                            |
| settings の Bash の deny / ask     | `.codex/rules/claude-permissions.rules` | 手で写す（漏れはテストが落とす）                              |
| settings の hooks                  | `.codex/hooks.json`                     | `.codex/hooks/claude-hooks.sh` が毎回 settings を読んで流す   |
| 道具の名前（`EnterWorktree` など） | —                                       | `.codex/config.toml` の `developer_instructions` で読み替える |
| `.mcp.json` の Playwright MCP      | `.codex/config.toml` の `mcp_servers`   | 同じ起動コマンドを書く（揃っていることはテストが見る）        |

`.codex/hooks.json` は変えない。Codex は hook の宣言が変わるたびに、人の信頼（`/hooks`）をやり直させるため。

## 画面確認のブラウザ（Playwright MCP）

登録（`.mcp.json`・`.codex/config.toml`）と設定ファイル（`.claude/playwright-mcp.json`）をリポジトリに置き、手元のユーザー設定には頼らない。
MCP の既定は headed で、別のマシンで clone すると窓が人の作業の前面に出るため。信頼したフォルダでは、ユーザー設定に同名の登録があってもリポジトリ側が勝つ。

- 起動は `/bin/sh -c` で、作業ツリーの根を `git rev-parse --show-toplevel` で取り（worktree でもその作業ツリーの設定を読む）、`$HOME` へ `cd` してから `npx` を叩く（リポジトリのランタイムの指定を踏まない）。版は起動コマンドで固定する。
- 設定ファイルで headless と `chromium-headless-shell`・日本語・東京の時刻帯を明示する。ブラウザ本体が無いと MCP が `npx @playwright/mcp@<版> install-browser chromium-headless-shell` を案内して止まる。
- 目で見たいときは、その人の手元だけに `claude mcp add -s local playwright …` で headed の登録を足す（local がリポジトリの登録に勝つ。消せば戻る）。
- `codex exec` の sandbox の中ではブラウザを起動させない（skill `delegate` と `.codex/config.toml`）。起動できずに別のブラウザを試し、OS のクラッシュの画面が出るため。

## 出し先（Claude か Codex か）

`node scripts/delegate-target.ts` が、Codex の CLI があって使用率が 80% 未満なら `codex`、それ以外は `claude` を返す。
使用率は Codex が手元に残すセッションの記録（`~/.codex/sessions/`）の、いちばん新しい `rate_limits` から読む。

## 人がやること

- Codex で、このリポジトリの hook を信頼する（Codex の `/hooks`）。`.codex/hooks.json` を変えない限り1回でよい。
- PR のレビューとマージ（人が Merge when ready を押して merge queue に入れる）。
- GitHub 側の設定の変更（`docs/github-settings.md`）。
