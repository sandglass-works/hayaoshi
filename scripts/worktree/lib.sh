#!/usr/bin/env bash
#
# タスクごとの git worktree で、**名前から決まるもの**を1箇所で決める共通部分（docs/worktree.md）。
#
# 作る側（create.sh / setup.sh / env-init.sh）と消す側（remove.sh / prune.sh）が同じ名前から
# 同じ置き場・ブランチを導けないと、消し漏れか、他人の worktree を消すことになる。
#
#   wt_main_root [<作業ツリー>]   … 本体のクローン（.git を持つ方）。worktree の中からでも辿れる
#   wt_home [<作業ツリー>]        … worktree の置き場（本体の .claude/worktrees/）
#   wt_find <名前> [<作業ツリー>] … 登録済みの worktree のうち、ディレクトリ名がそれのもののパス
#   wt_is_linked <作業ツリー>     … それが（本体ではなく）追加の worktree なら 0
#   wt_parse_name <名前>          … `種類|番号|slug|ディレクトリ名`
#   wt_busy_pids <パス> [<除くPID>] … cwd がその中にあるプロセスの PID（1行1つ）
#   wt_removal_blocker <パス>      … worktree を残す理由。片づけてよければ空
#   wt_env_get <ファイル> <キー>    … .env の1行の値（ポート・暗号方式を読むためだけに使う。秘密のキーには使わない）
#   wt_used_ports <本体> <除く作業ツリー> … ほかの worktree の .env が持つ待受ポート（1行1つ）
#   wt_pick_offset <本体> <作業ツリー> … 範囲の中で、どの worktree も持たず・いま listen されていない番号
#
# worktree ごとに分けるもの:
#   - 待受ポート … アプリ（SERVER_PORT）と WebSocket（REVERB_SERVER_PORT・REVERB_PORT）。本体は .env.example の
#     既定値（8000・8080）、worktree は下の範囲から同じ番号を1つ取る。Reverb のクライアントは REVERB_PORT へ繋ぐので、
#     固定ポートの取り合いを放っておくと別の worktree の WebSocket に繋がる
#
# 名前から決めないもの（決めなくても分かれるもの）:
#   - 手元の SQLite … DATABASE_URL は作業場所からの相対パス（sqlite:storage/database.sqlite）。
#     worktree ごとに最初から分かれ、worktree を消せば一緒に消える。絶対パスへ向けない
#   - Vite の dev サーバーのポート … vite が空いているものを自分で選び、public/hot に書く（Laravel の Vite プラグイン）
#
# 置き場は Claude Code の既定と同じ `<本体>/.claude/worktrees/`。.gitignore に書き、道具ごとの除外は
# tooling/tests/quality-gate-ignores.test.ts が見張る。
# macOS の /bin/bash（3.2）で動くように書く（連想配列・空配列の展開を使わない）。

# ブランチの種類（CLAUDE.md「ブランチと PR」）。
WT_KINDS="feat fix chore docs refactor test"
# 新しいブランチの向け先（GitHub Flow なので常にこれ）。
WT_BASE_BRANCH="main"
# worktree の待受ポートの範囲（アプリと WebSocket は同じ番号を使う）。本体の既定値（8000・8080）とは重ならない。
WT_APP_PORT_BASE=8100
WT_REVERB_PORT_BASE=8300
WT_PORT_SLOTS=100

wt_main_root() {
  local dir="${1:-$PWD}" common
  common=$(git -C "$dir" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 1
  dirname "$common"
}

wt_home() {
  local main
  main=$(wt_main_root "${1:-$PWD}") || return 1
  printf '%s' "$main/.claude/worktrees"
}

# 置き場ではなく登録（git worktree list）から探す。置き場の外に作られたものも名前で片づけられる。
wt_find() {
  local name="$1" main
  main=$(wt_main_root "${2:-$PWD}") || return 1
  git -C "$main" worktree list --porcelain | sed -n 's/^worktree //p' |
    awk -v n="/$name" -v m="$main" '$0 != m && substr($0, length($0) - length(n) + 1) == n { print; exit }'
}

wt_is_linked() {
  local dir="${1:-$PWD}" gitdir common
  gitdir=$(git -C "$dir" rev-parse --path-format=absolute --git-dir 2>/dev/null) || return 1
  common=$(git -C "$dir" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 1
  [ "$gitdir" != "$common" ]
}

wt_is_kind() {
  case " $WT_KINDS " in *" $1 "*) return 0 ;; esac
  return 1
}

# 名前の形（EnterWorktree の name / `pnpm wt:new` の引数）と、返す `種類|番号|slug|ディレクトリ名`:
#   chore-13-worktree / chore/13-worktree → chore|13|worktree|13-worktree（新しく作るか、既にあれば入り直す）
#   13 / chore-13                         → |13||13（既にある */13-* のブランチへ入り直す）
#   13-worktree                           → ?|13|worktree|13-worktree（種類が無い。create.sh が止める）
#   それ以外（サブエージェントの自動名）  → wt|||<名前>（ブランチは wt/<名前>）
# 種類に既定値を置かないのは、種類はコミットの中身で決まり、push した後のブランチ名は直しにくいため。
wt_parse_name() {
  local raw="${1#/}" kind="" rest number slug
  local head="${raw%%[-/]*}"
  if [ "$head" != "$raw" ] && wt_is_kind "$head"; then
    kind=$head
    rest=${raw#"$head"?}
  else
    rest=$raw
  fi
  number=${rest%%-*}
  case "$number" in
    '' | *[!0-9]*)
      printf 'wt|||%s\n' "$(printf '%s' "$raw" | tr -c 'A-Za-z0-9._-' '-')"
      return 0
      ;;
  esac
  slug=""
  [ "$rest" = "$number" ] || slug=$(printf '%s' "${rest#*-}" | tr -c 'A-Za-z0-9._-' '-')
  if [ -z "$slug" ]; then
    printf '|%s||%s\n' "$number" "$number"
    return 0
  fi
  printf '%s|%s|%s|%s\n' "${kind:-?}" "$number" "$slug" "$number-$slug"
}

# cwd がその worktree の中にあるプロセス（テストの実行中・push の品質ゲート・dev サーバー・開いたままの
# セッションやターミナル）。消す側はこれが空でなければ消さない。
wt_busy_pids() {
  local path="$1" me="${2:-$$}"
  lsof -nP -d cwd -Fpn 2>/dev/null | awk -v p="$path" -v me="$me" '
    /^p/ { pid = substr($0, 2) }
    /^n/ { n = substr($0, 2); if ((n == p || index(n, p "/") == 1) && pid != me) print pid }' | sort -u
}

# Git が削除を断る worktree の DB を先に消さない。prune の dry-run でも同じ判定を使う。
wt_removal_blocker() {
  local path="$1" busy gitdir dirty
  busy=$(wt_busy_pids "$path" "$$")
  if [ -n "$busy" ]; then
    echo "中でプロセスが動いている（PID: $(printf '%s' "$busy" | tr '\n' ' ')）。止めてからやり直す"
  elif ! wt_is_linked "$path" || ! gitdir=$(git -C "$path" rev-parse --absolute-git-dir); then
    echo "worktree の登録を確かめられない"
  elif [ -f "$gitdir/locked" ]; then
    echo "worktree がロックされている"
  elif ! dirty=$(git -C "$path" status --porcelain --untracked-files=normal); then
    echo "変更の有無を確かめられない"
  elif [ -n "$dirty" ]; then
    dirty=$(head -3 <<<"$dirty" | cut -c4- | tr '\n' ' ')
    echo "未コミットの変更か追跡外のファイルがある（${dirty% }…）。要らないと確かめたら人が消す"
  fi
}

# .env の1行の値（`KEY=値`。前後の引用符は外す）。無ければ空。
wt_env_get() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 0
  sed -n "s/^${key}=//p" "$file" | tail -1 | sed -e 's/^"//' -e 's/"$//'
}

wt_used_ports() {
  local main="$1" self="$2" wt
  git -C "$main" worktree list --porcelain | sed -n 's/^worktree //p' | while IFS= read -r wt; do
    [ "$wt" != "$self" ] && [ "$wt" != "$main" ] || continue
    wt_env_get "$wt/.env" SERVER_PORT
    wt_env_get "$wt/.env" REVERB_SERVER_PORT
  done | grep -E '^[0-9]+$' | sort -u
}

wt_port_listening() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

wt_pick_offset() {
  local main="$1" self="$2" used i app reverb
  used=" $(wt_used_ports "$main" "$self" | tr '\n' ' ') "
  i=0
  while [ "$i" -lt "$WT_PORT_SLOTS" ]; do
    app=$((WT_APP_PORT_BASE + i))
    reverb=$((WT_REVERB_PORT_BASE + i))
    case "$used" in *" $app "* | *" $reverb "*) i=$((i + 1)) && continue ;; esac
    if ! wt_port_listening "$app" && ! wt_port_listening "$reverb"; then
      printf '%s\n' "$i"
      return 0
    fi
    i=$((i + 1))
  done
  return 1
}
