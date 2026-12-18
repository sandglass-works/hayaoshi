#!/usr/bin/env bash
#
# マージ済みの PR の worktree とローカルのブランチを**片づける**。`pnpm wt:prune [--dry-run]`（docs/worktree.md）。
#
#   wt:new（新しいブランチを作る直前）と、本体での pull（.husky/post-merge と、rebase の pull の .husky/post-rewrite・裏で）からも呼ぶ。
#   git にも GitHub にも「PR がマージされたら手元の worktree を消す」機能は無いので、必ず通る操作に相乗りさせる。
#   定期実行にしないのは、手元のマシンは寝ている時間が長く、動けば他の作業の最中に消しに来るため。
#
# 消すのは次を**全部**満たすブランチだけ（1つでも外れたら残し、理由を出す）:
#   1. そのブランチを head にした PR が MERGED（squash merge なので git branch --merged では判定できない）
#   2. ローカルのブランチの先頭が、その PR の head のコミットと同じ（マージ後に足したコミットがあれば残す）
#   3. origin にブランチが残っているなら、その先頭も同じ
#   4. worktree があるなら、中で動いているプロセスが無い（dev サーバー・開いたままのセッションやターミナル）
#   5. worktree があるなら、ロック・未コミットの変更・追跡外のファイルが無い（git worktree remove が断る形。
#      **remove.sh に任せず、ここで先に見る**。任せると dry-run が「消す予定」と出し、実際は消えない）
# ブランチの無い（detached HEAD の）worktree は、HEAD が origin/main に取り込み済みなら 4・5 で判定して消す。
# main と本体で開いているブランチには触らない。origin のブランチは消さない。
# 消したブランチは SHA を出す。戻すなら `git branch <名前> <SHA>`。
#
# 経過はすべて stderr へ（create.sh は stdout を worktree のパスとして返すため）。
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"
# shellcheck source=docker.sh
. "$HERE/docker.sh"

say() { echo "wt:prune: $*" >&2; }

dry_run=false
fetch=true
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=true ;;
    --no-fetch) fetch=false ;;
    *)
      say "知らない引数 '${arg}'（使えるのは --dry-run / --no-fetch）"
      exit 2
      ;;
  esac
done
[ -z "${SKIP_WT_PRUNE:-}" ] || exit 0

main=$(wt_main_root "$PWD") || {
  say "${PWD} は git の作業ツリーではない"
  exit 1
}
g() { git -C "$main" "$@"; }

# post-merge は裏で走らせるので、続けて pull すると2本が同じ worktree を消しに行く。1本ずつ通す。
# shellcheck source=../lib/single-run.sh
. "$HERE/../lib/single-run.sh"
single_run_lock "hayaoshi-wt-prune" >&2

if $fetch && ! $dry_run; then
  g fetch --quiet --prune origin 2>/dev/null || say "git fetch に失敗した（手元の origin/* のまま判定する）"
fi
# ディレクトリを手で消した worktree の登録だけを落とす（残っているとブランチを消せない）。
$dry_run || g worktree prune

# 以前にディレクトリだけ消えた分。PR の有無や GitHub への接続には依存しない。
wt_prune_docker "$main" "$dry_run" >&2 || say "Docker の分が残った。Git の片づけは続ける"

removed_wt=0
removed_br=0
kept=0
keep() {
  say "残す ${1}: ${2}"
  kept=$((kept + 1))
}

# worktree を消してよいかを見て（4・5）、よければ消す。ブランチの片づけと detached HEAD の片づけで同じ判定を使う。
# 消した（dry-run なら消す予定）なら 0、残したなら 1。
remove_if_idle() {
  local label="$1" wt="$2" reason
  reason=$(wt_removal_blocker "$wt")
  if [ -n "$reason" ]; then
    keep "$label" "worktree ${wt} を残した。$reason"
    return 1
  fi
  if $dry_run; then
    say "消す予定: worktree ${wt}"
    return 0
  fi
  bash "$HERE/remove.sh" "$wt" >&2
  if g worktree list --porcelain | grep -qxF "worktree $wt"; then
    keep "$label" "worktree ${wt} を消せなかった（理由は上の wt:rm）"
    return 1
  fi
  removed_wt=$((removed_wt + 1))
  return 0
}

# detached HEAD の worktree（GitHub への問い合わせが要らないので先に流す）。
detached=$(g worktree list --porcelain | awk '
  /^worktree / { path = substr($0, 10) }
  /^HEAD / { head = substr($0, 6) }
  /^detached$/ { print path "\t" head }')
while IFS=$'\t' read -r wt head <&3; do
  [ -n "$wt" ] && [ "$wt" != "$main" ] || continue
  if ! g merge-base --is-ancestor "$head" "refs/remotes/origin/$WT_BASE_BRANCH" 2>/dev/null; then
    keep "${wt}（detached HEAD）" "HEAD ${head} が origin/${WT_BASE_BRANCH} に無い"
    continue
  fi
  remove_if_idle "${wt}（detached HEAD）" "$wt" || true
done 3<<<"$detached"

# テストは偽物に差し替える（本物の GitHub へ問い合わせない）。
gh="${WT_GH:-gh}"
command -v "$gh" >/dev/null && command -v jq >/dev/null || {
  say "gh か jq が無いので、ブランチは片づけない"
  exit 1
}

protect=$(g branch --show-current)
candidates=$(g for-each-ref --format='%(refname:short)' refs/heads/ |
  grep -v -x -F "$WT_BASE_BRANCH" | grep -v -x -F "${protect:-(detached)}" || true)
if [ -n "$candidates" ]; then
  # マージ済みの PR（`<ブランチ><TAB><head の SHA><TAB><PR 番号>`）。ブランチごとに gh を呼ぶと
  # 100本で数十秒かかるので、GraphQL の別名で50本ずつ束ねて引く。
  query_merged() {
    local i=0 decl="" body="" b
    local args=()
    for b in "$@"; do
      decl="$decl, \$b$i: String!"
      body="$body b$i: pullRequests(headRefName: \$b$i, states: MERGED, first: 5) { nodes { number headRefName headRefOid } }"
      args+=(-f "b$i=$b")
      i=$((i + 1))
    done
    "$gh" api graphql -F owner='{owner}' -F name='{repo}' \
      -f query="query(\$owner: String!, \$name: String!$decl) { repository(owner: \$owner, name: \$name) {$body } }" \
      "${args[@]}" |
      jq -r '.data.repository[] | .nodes[] | [.headRefName, .headRefOid, (.number | tostring)] | @tsv'
  }

  merged=""
  chunk=()
  flush() {
    [ ${#chunk[@]} -gt 0 ] || return 0
    local out
    out=$(cd "$main" && query_merged "${chunk[@]}") || return 1
    merged="$merged$out"$'\n'
    chunk=()
  }
  while IFS= read -r b; do
    chunk+=("$b")
    if [ ${#chunk[@]} -ge 50 ]; then flush || break; fi
  done <<<"$candidates"
  flush || {
    say "GitHub に PR の状態を問い合わせられない（\`gh auth status\` を確かめる）。ブランチは何も消さない"
    exit 1
  }

  # いま worktree が持っているブランチ（`<ブランチ><TAB><パス>`）。
  worktrees=$(g worktree list --porcelain | awk '
    /^worktree / { path = substr($0, 10) }
    /^branch refs\/heads\// { print substr($0, 19) "\t" path }')

  # 候補は標準入力ではなく fd 3 から読む。中で呼ぶものが標準入力を読むと残りの候補まで食べられ、
  # 1件消したところでループが終わる。
  while IFS= read -r b <&3; do
    prs=$(printf '%s' "$merged" | awk -F'\t' -v b="$b" '$1 == b { print $2 "\t" $3 }')
    # マージ済みの PR が無い＝作業中か PR 前。黙って残す。
    [ -n "$prs" ] || continue

    sha=$(g rev-parse "refs/heads/$b")
    pr=$(printf '%s\n' "$prs" | awk -F'\t' -v s="$sha" '$1 == s { print $2; exit }')
    if [ -z "$pr" ]; then
      keep "$b" "マージ済みの PR の head より後にコミットがある"
      continue
    fi
    if g show-ref --verify --quiet "refs/remotes/origin/$b" && [ "$(g rev-parse "refs/remotes/origin/$b")" != "$sha" ]; then
      keep "$b" "origin の ${b} が PR の head と違う"
      continue
    fi

    wt=$(printf '%s\n' "$worktrees" | awk -F'\t' -v b="$b" '$1 == b { print $2; exit }')
    if [ -n "$wt" ]; then
      [ "$wt" != "$main" ] || continue
      remove_if_idle "$b" "$wt" || continue
    fi

    if $dry_run; then
      say "消す予定: ブランチ ${b}（PR #${pr}・${sha}）"
    elif g branch -D "$b" >/dev/null; then
      say "ブランチ ${b} を消した（PR #${pr}。戻すなら \`git branch ${b} ${sha}\`）"
      removed_br=$((removed_br + 1))
    else
      keep "$b" "git branch -D に失敗した"
    fi
  done 3<<<"$candidates"
fi

if $dry_run; then
  say "dry-run: 何も消していない（Git で残す ${kept} 件）"
elif [ $((removed_wt + removed_br + kept)) -gt 0 ]; then
  say "worktree ${removed_wt} 件・ブランチ ${removed_br} 件を片づけた（残す ${kept} 件）"
fi
exit 0
