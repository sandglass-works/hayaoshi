#!/usr/bin/env bash
#
# タスクの worktree を**片づける**（docs/worktree.md）。
#
#   Claude Code の WorktreeRemove フック … stdin の JSON（worktree_path）を読む。
#     ExitWorktree で消すと決めたとき・セッション終了時の片づけで走る（出力も終了コードも見られない。
#     ここで消せなかったものは、後でマージ済みの片づけ prune.sh が拾う）。
#   手で片づける … `pnpm wt:rm <パス|名前>`。
#
# 何をするか:
#   1. まだ中で動いているプロセス（cwd がその中）があれば、何も消さずに理由と PID を出して終わる。
#      dev サーバーも止めない（名前一致で止めると、別の worktree や人が見ている画面まで落とす）
#   2. 変更やロックがないことを確かめてから、中で Compose を片づける。
#   3. git worktree remove（**--force は付けない**）
#
# ブランチは消さない（push 済みの作業や PR の元なので）。node_modules・`.env`・手元の SQLite（storage/database.sqlite）は
# worktree のディレクトリごと消える。
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"
# shellcheck source=docker.sh
. "$HERE/docker.sh"

say() { echo "wt:rm: $*" >&2; }

target=""
if [ $# -gt 0 ]; then
  target="$1"
else
  [ -t 0 ] && {
    say "片づける worktree のパスか名前を渡す（例: pnpm wt:rm 13-some-task）"
    exit 2
  }
  input=$(cat)
  command -v jq >/dev/null || exit 0
  target=$(jq -r '.worktree_path // .path // empty' <<<"$input")
fi
[ -n "$target" ] || {
  say "片づける worktree のパスか名前を渡す（例: pnpm wt:rm 13-some-task）"
  exit 2
}

case "$target" in
  /* | ./* | ../*) path="$target" ;;
  *)
    if [ -d "$target" ]; then
      path="$target"
    else
      # 置き場ではなく登録から探す。
      path=$(wt_find "$target" "$PWD" 2>/dev/null || wt_find "$target" "$HERE")
      [ -n "$path" ] || path="$(wt_home "$HERE")/$target"
    fi
    ;;
esac
[ -d "$path" ] && path="$(cd "$path" && pwd -P)"
path="${path%/}"

# 判定は**渡されたパスのリポジトリ**で行う（このスクリプトの置き場ではなく）。置き場で決めると、
# worktree の中から「本体」のつもりで自分の頂点を渡したときに、登録済みの worktree として消してしまう。
main=$(wt_main_root "${path}" 2>/dev/null || wt_main_root "$HERE") || exit 1

registered=$(git -C "$main" worktree list --porcelain | sed -n 's/^worktree //p')
printf '%s\n' "$registered" | grep -qxF "$path" || {
  say "${path} は worktree として登録されていない（\`git worktree list\` で確かめる）"
  exit 1
}
[ "$path" != "$main" ] || {
  say "${path} は本体のクローンなので片づけない"
  exit 1
}
[ "$main" = "$(wt_main_root "$PWD" || wt_main_root "$HERE")" ] || {
  say "別のリポジトリの worktree は片づけない"
  exit 1
}

# 1. プロセスや変更を確認する。作業中の DB も残す。
reason=$(wt_removal_blocker "$path")
if [ -n "$reason" ]; then
  say "${path} を残した。$reason"
  exit 1
fi

# 2. Compose の設定が残っているうちにコンテナ・ローカルイメージ・ボリュームを消す。
wt_compose_down "$main" "$path" >&2 || say "${path} の Docker の分が残った。worktree の片づけは続ける"

# 3. worktree 本体。ここまでに増えた変更も Git に確認させる。
if ! git -C "$main" worktree remove "$path" >&2; then
  say "${path} に未コミットの変更か追跡外のファイルがあるので残した。要らないと確かめたら人が消す"
  exit 1
fi
say "${path} を消した（ブランチは残してある）"
