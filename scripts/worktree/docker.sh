#!/usr/bin/env bash
# remove.sh / prune.sh から使う。進捗は呼び出し側で stderr に送る。

# Compose の既定名に合わせて小文字にし、使えない記号と先頭の - や _ を除く。
wt_project_name() {
  printf '%s' "${1##*/}" | LC_ALL=C tr 'A-Z' 'a-z' | LC_ALL=C tr -cd 'a-z0-9_-' | sed 's/^[-_]*//'
}

# 停止したコンテナも含める。作業場所のラベルがないものも、同名の衝突を検出するために残す。
wt_docker_containers() {
  docker ps -a --no-trunc --filter label=com.docker.compose.project \
    --format '{"project":{{json (.Label "com.docker.compose.project")}},"dir":{{json (.Label "com.docker.compose.project.working_dir")}},"container":{{json .ID}}}'
}

wt_compose_down() (
  local main="$1" path="$2" project protected
  cd "$path" || return 1
  # 古い worktree に設定がなければ、親を辿って本体の compose.yaml を使わせない。
  [ -f compose.yaml ] && [ ! -L compose.yaml ] || return 0
  project=$(wt_project_name "$path") || return 1
  protected=$(wt_project_name "$main") || return 1
  [ -n "$project" ] && [ "$project" != "$protected" ] || return 1
  wt_docker_containers | jq -se --arg name "$project" --arg path "$path" \
    'all(.[]; .project != $name or .dir == $path)' >/dev/null || return 1

  # 呼び出した側の環境や設定ファイルに別のプロジェクトが指定されていても、ここだけに絞る。
  COMPOSE_PROJECT_NAME="$project" COMPOSE_FILE=compose.yaml docker compose down --rmi local -v --remove-orphans
)

# 一覧が途中で欠けると同名の別プロジェクトを見落とす。全件の取得が成功するまで何も消さない。
wt_docker_inventory() {
  local images
  wt_docker_containers || return 1
  docker volume ls --filter label=com.docker.compose.project \
    --format '{"project":{{json (.Label "com.docker.compose.project")}},"volume":{{json .Name}}}' || return 1
  # image ls ではラベルの値を出せない。タグが複数付いた同じ ID は一度だけ調べる。
  images=$(docker image ls --filter label=com.docker.compose.project -q --no-trunc | sort -u) || return 1
  [ -n "$images" ] || return 0
  xargs docker image inspect --format '{"project":{{json (index .Config.Labels "com.docker.compose.project")}},"image":{{json .Id}}}' <<<"$images"
}

wt_prune_docker() {
  local main="$1" dry_run="$2" home protected rows project dir containers images volumes detail names
  local -a ids
  home=$(wt_home "$main") || return 1
  protected=$(wt_project_name "$main") || return 1
  # 置き場自体が別の場所に向いていたり、中を確認できなかったりすれば不在と断定できない。
  for dir in "$main/.claude" "$home"; do
    [ ! -L "$dir" ] || return 1
    [ ! -e "$dir" ] || { [ -d "$dir" ] && [ -x "$dir" ]; } || return 1
  done

  # worktree は置き場の直下だけ。全コンテナの作業場所が一致した場合だけディレクトリ名を返す。
  # 空欄は持ち主不明。別の場所と分かるものは出さない。区切りには名前・ID に使えない | を使う。
  rows=$(wt_docker_inventory | jq -rs --arg prefix "$home/" '
    group_by(.project)[] |
    .[0].project as $project |
    select($project | test("^[a-z0-9][a-z0-9_-]*\\z")) |
    ([.[] | select(.container) | .dir] | unique) as $dirs |
    select($dirs == [] or any($dirs[]; . == "" or startswith($prefix))) |
    (if ($dirs | length) == 1 and ($dirs[0] | startswith($prefix))
     then $dirs[0] | ltrimstr($prefix) else "" end) as $dir |
    (map(.container // empty)) as $containers |
    (map(.image // empty)) as $images |
    (map(.volume // empty)) as $volumes |
    [$project, (if $dir | test("^[a-zA-Z0-9._-]+\\z") and . != "." and . != ".." then $dir else "" end),
     ($containers | join(" ")), ($images | join(" ")), ($volumes | join(" ")),
     "コンテナ \($containers | length) 個、イメージ \($images | length) 個、ボリューム \($volumes | length) 個",
     ([$containers[][:12], $images[][:19], $volumes[]] | join(" "))] | join("|")
  ') || return 1

  while IFS='|' read -r project dir containers images volumes detail names <&3; do
    [ -n "$project" ] || continue
    detail="Docker ${project}（${detail}）"
    if [ -z "$dir" ] || [ "$project" = "$protected" ]; then
      say "残す: $detail 持ち主を特定できない。$names"
      continue
    fi
    [ ! -e "$home/$dir" ] && [ ! -L "$home/$dir" ] || continue
    if $dry_run; then
      say "消す予定: $detail $names"
      continue
    fi

    # コンテナは確認した ID だけ。イメージとボリュームは使用中なら Docker に削除を断らせる。
    read -r -a ids <<<"$containers"
    if ! docker container rm -f "${ids[@]}" >/dev/null; then
      say "残す: $detail コンテナを消せなかった"
      continue
    fi
    if [ -n "$images" ]; then
      read -r -a ids <<<"$images"
      docker image rm "${ids[@]}" >/dev/null || say "$project のイメージが残った"
    fi
    if [ -n "$volumes" ]; then
      read -r -a ids <<<"$volumes"
      docker volume rm "${ids[@]}" >/dev/null || say "$project のボリュームが残った"
    fi
    say "Docker $project のコンテナを消した"
  done 3<<<"$rows"
}
