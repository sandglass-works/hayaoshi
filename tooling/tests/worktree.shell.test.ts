/**
 * タスクごとの worktree を作る・消す・片づける仕掛け（scripts/worktree/）を、シェルごと起こして確かめる（docs/worktree.md）。
 *
 * **このリポジトリ自身には当てない。** 毎回、一時ディレクトリに origin（bare）と本体のクローンを作り、cwd をそこに置く
 * （判定を間違えたスクリプトが、テストを走らせている worktree を消しうる）。GitHub には繋がない。
 * `pnpm` は husky の代わりに `.husky/_/post-merge` を作るだけの偽物、`go` は `key:generate --show` で鍵を返すだけの偽物、
 * `gh` は PR の一覧を返すだけ、`docker` はラベルを返して削除の呼び出しを記録するだけの偽物を PATH に差し込む。
 * ロックの置き場（TMPDIR）も一時ディレクトリにして、手元で走っている本物のゲートと取り合わない。
 */
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vite-plus/test';
import { CHILD_TIMEOUT_MS, childEnv } from '../testing/child-env.ts';
import { REPO_ROOT } from '../testing/sources.ts';

const BASE = realpathSync(mkdtempSync(join(tmpdir(), 'hayaoshi-wt-')));
afterAll(() => rmSync(BASE, { recursive: true, force: true }));

const SCRIPTS = join(REPO_ROOT, 'scripts', 'worktree');
const LOCKS = join(BASE, 'locks');
const BIN = join(BASE, 'bin');
mkdirSync(LOCKS);
mkdirSync(BIN);

// husky の prepare の代わり。NO_HOOKS なら何も作らない（フックが用意されなかった形）。
writeFileSync(
    join(BIN, 'pnpm'),
    [
        '#!/bin/sh',
        '[ "$1" = install ] || exit 0',
        '[ -z "${NO_HOOKS:-}" ] || exit 0',
        "mkdir -p .husky/_ && echo '*' > .husky/_/.gitignore",
        "printf '#!/bin/sh\\n' > .husky/_/post-merge && chmod +x .husky/_/post-merge",
        '',
    ].join('\n'),
);
chmodSync(join(BIN, 'pnpm'), 0o755);
// `go run . key:generate --show` の代わり（ダミーの鍵を返す）。ほかの go のコマンドは何もしない。
writeFileSync(
    join(BIN, 'go'),
    [
        '#!/bin/sh',
        '[ "$1 $2 $3 ${4:-}" = "run . key:generate --show" ] || exit 0',
        '[ -z "${FAIL_KEY:-}" ] || exit 1',
        '[ -z "${KEY_CALLS:-}" ] || { echo called >> "$KEY_CALLS"; sleep 1.2; }',
        'echo generated-by-fake-go',
        '',
    ].join('\n'),
);
chmodSync(join(BIN, 'go'), 0o755);
// GraphQL の答えの代わり。GH_FAIL なら問い合わせに失敗した形。
writeFileSync(join(BIN, 'gh'), '#!/bin/sh\n[ -z "${GH_FAIL:-}" ] || exit 1\ncat "$GH_JSON"\n');
chmodSync(join(BIN, 'gh'), 0o755);
// Docker を起動しているマシンでも実物には繋がない。記録はテスト用のクローンの外に置く。
writeFileSync(
    join(BIN, 'docker'),
    `#!/bin/sh
[ -z "$DOCKER_OFFLINE" ] || exit 1
case "$1 $2" in
  "ps "*) printf '%s\\n' "$CONTAINERS" ;;
  "volume ls") printf '%s\\n' "$VOLUMES" ;;
  "image ls") [ -z "$IMAGES" ] || echo sha256:abc ;;
  "image inspect") printf '%s\\n' "$IMAGES"; [ -z "$INSPECT_FAIL" ] ;;
  "compose down") echo "$PWD $COMPOSE_PROJECT_NAME $*" >> "$DOCKER_LOG" ;;
  *) echo "$*" >> "$DOCKER_LOG" ;;
esac
`,
    { mode: 0o755 },
);

let seq = 0;
const SECRET = 'DEV_ONLY_VALUE_SHOULD_NOT_BE_PRINTED';

function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        env: childEnv(),
        encoding: 'utf8',
        timeout: CHILD_TIMEOUT_MS,
    }).trim();
}

const EXAMPLE = [
    'APP_KEY=',
    'APP_URL=http://localhost:8000',
    'SERVER_PORT=8000',
    'REVERB_SERVER_PORT=8080',
    'REVERB_PORT=8080',
    'DATABASE_URL=sqlite:storage/database.sqlite',
    '',
].join('\n');

/** origin（bare）と、それを origin にした本体のクローン。本体には雛形（.env.example）と手元の .env を置く。 */
function repo() {
    const dir = join(BASE, `r${String(seq++)}`);
    mkdirSync(dir);
    const origin = join(dir, 'origin.git');
    const main = join(dir, 'app');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env: childEnv(), timeout: CHILD_TIMEOUT_MS });
    execFileSync('git', ['init', '-q', '-b', 'main', main], { env: childEnv(), timeout: CHILD_TIMEOUT_MS });
    writeFileSync(join(main, 'README.md'), 'x\n');
    writeFileSync(join(main, 'compose.yaml'), 'services: {}\n');
    writeFileSync(join(main, '.gitignore'), '.claude/worktrees/\n.env*\n!.env.example\n/storage/*.sqlite\n');
    writeFileSync(join(main, '.env.example'), EXAMPLE);
    git(main, 'add', '.');
    git(main, 'commit', '-q', '-m', 'init');
    git(main, 'remote', 'add', 'origin', origin);
    git(main, 'push', '-q', 'origin', 'main');
    git(main, 'fetch', '-q', 'origin');
    git(main, 'config', 'core.hooksPath', '.husky/_');
    writeFileSync(join(main, '.env'), EXAMPLE.replace('APP_KEY=', `APP_KEY=${SECRET}`));
    return { dir, main, home: join(main, '.claude', 'worktrees') };
}

/** 本体に、ブランチを持つ worktree を直に足す（片づけの対象を作る）。 */
function addWorktree(main: string, branch: string, dir: string) {
    const path = join(main, '.claude', 'worktrees', dir);
    git(main, 'worktree', 'add', '-q', '-b', branch, path, 'origin/main');
    return path;
}

const shellEnv = {
    PATH: `${BIN}:${process.env['PATH'] ?? ''}`,
    TMPDIR: LOCKS,
    SINGLE_RUN_HELD: '',
    WT_GH: join(BIN, 'gh'),
    GH_JSON: join(BASE, 'none.json'),
};

function sh(
    cwd: string,
    shell: 'bash' | 'sh',
    args: string[],
    opts: { input?: string; env?: Record<string, string> } = {},
) {
    const r = spawnSync(shell, args, {
        cwd,
        input: opts.input ?? '',
        encoding: 'utf8',
        env: childEnv({ ...shellEnv, DOCKER_LOG: join(cwd, '..', 'docker.log'), ...opts.env }),
        timeout: CHILD_TIMEOUT_MS,
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const dockerLog = (dir: string) =>
    existsSync(join(dir, 'docker.log')) ? readFileSync(join(dir, 'docker.log'), 'utf8') : '';
const wt = (script: string, cwd: string, args: string[] = [], opts: Parameters<typeof sh>[3] = {}) =>
    sh(cwd, 'bash', [join(SCRIPTS, script), ...args], opts);

function lib(cwd: string, fn: string, ...args: string[]) {
    // 標準入力には固定の命令だけを渡し、パス・関数名・引数は位置引数として渡す。
    const r = sh(cwd, 'bash', ['-s', '--', join(SCRIPTS, 'lib.sh'), fn, ...args], {
        input: '. "$1" && shift && "$@"\n',
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
}

async function initPair(main: string, roots: [string, string], env: Record<string, string>) {
    const results = await Promise.all(
        roots.map(
            (root) =>
                new Promise<{ error: Error | null; output: string }>((resolve) => {
                    execFile(
                        'bash',
                        [join(SCRIPTS, 'env-init.sh'), root],
                        {
                            cwd: main,
                            env: childEnv({ ...shellEnv, ...env }),
                            timeout: 15_000,
                        },
                        (error, stdout, stderr) => resolve({ error, output: stdout + stderr }),
                    );
                }),
        ),
    );
    for (const { error, output } of results) expect(error, output).toBeNull();
    return results.map(({ output }) => output).join('');
}

writeFileSync(join(BASE, 'none.json'), JSON.stringify({ data: { repository: {} } }));
/** マージ済みの PR の一覧を返すように偽の gh を仕込む。 */
function mergedPrs(prs: { branch: string; oid: string }[]) {
    const file = join(BASE, `prs${String(seq++)}.json`);
    const nodes = prs.map((p, i) => ({ number: i + 1, headRefName: p.branch, headRefOid: p.oid }));
    writeFileSync(file, JSON.stringify({ data: { repository: { b0: { nodes } } } }));
    return { GH_JSON: file };
}

describe('名前から決まるもの（lib.sh）', () => {
    it('名前の形から種類・番号・ディレクトリ名を決める', () => {
        const { main } = repo();
        expect(lib(main, 'wt_parse_name', 'chore-13-some-task')).toBe('chore|13|some-task|13-some-task');
        expect(lib(main, 'wt_parse_name', 'fix/13-bug')).toBe('fix|13|bug|13-bug');
        expect(lib(main, 'wt_parse_name', '13')).toBe('|13||13');
        expect(lib(main, 'wt_parse_name', 'chore-13')).toBe('|13||13');
        expect(lib(main, 'wt_parse_name', '13-some-task')).toBe('?|13|some-task|13-some-task');
        expect(lib(main, 'wt_parse_name', 'agent-a1b2')).toBe('wt|||agent-a1b2');
    });

    it('置き場は worktree の中から呼んでも本体基準で、探すのは置き場ではなく登録から', () => {
        const { dir, main, home } = repo();
        const inside = addWorktree(main, 'chore/1-a', '1-a');
        const outside = join(dir, 'elsewhere', '2-b');
        git(main, 'worktree', 'add', '-q', '-b', 'chore/2-b', outside, 'origin/main');
        expect(lib(inside, 'wt_home')).toBe(home);
        expect(lib(inside, 'wt_find', '2-b')).toBe(outside);
        expect(lib(main, 'wt_find', 'nothing')).toBe('');
    });

    it('.env の値を1つ読む（引用符は外す）', () => {
        const { main } = repo();
        const sample = join(main, 'sample $name.env');
        writeFileSync(sample, 'SERVER_PORT=8000\nAPP_NAME="hayaoshi"\nSERVER_PORT=8123\n');
        expect(lib(main, 'wt_env_get', sample, 'SERVER_PORT')).toBe('8123');
        expect(lib(main, 'wt_env_get', sample, 'APP_NAME')).toBe('hayaoshi');
        expect(lib(main, 'wt_env_get', sample, 'NOTHING')).toBe('');
    });
});

describe('作る（create.sh・setup.sh）', { timeout: 15_000 }, () => {
    it('stdout は worktree の絶対パスだけで、ブランチは origin/main から上流なしで切る', () => {
        const { main, home } = repo();
        const r = wt('create.sh', main, ['chore-7-trial']);
        expect(r.stderr).not.toContain(SECRET);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toBe(`${join(home, '7-trial')}\n`);
        const path = r.stdout.trim();
        expect(git(path, 'branch', '--show-current')).toBe('chore/7-trial');
        expect(git(path, 'rev-parse', 'HEAD')).toBe(git(main, 'rev-parse', 'origin/main'));
        expect(
            spawnSync('git', ['-C', path, 'rev-parse', '@{u}'], { env: childEnv(), timeout: CHILD_TIMEOUT_MS }).status,
        ).not.toBe(0);
    });

    it('Claude Code のフックの入力（stdin の JSON）でも作る', () => {
        const { main, home } = repo();
        const r = wt('create.sh', REPO_ROOT, [], { input: JSON.stringify({ name: 'docs-8-trial', cwd: main }) });
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toBe(`${join(home, '8-trial')}\n`);
    });

    it('本体の .env を写して待受ポートだけを差し替え、値は出さず、やり直してもポートを付け直さない', () => {
        const { main } = repo();
        const r = wt('create.sh', main, ['chore-9-trial']);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stderr).not.toContain(SECRET);
        const path = r.stdout.trim();
        const env = () => readFileSync(join(path, '.env'), 'utf8');
        expect(env()).toContain(`APP_KEY=${SECRET}\n`);
        expect(statSync(join(path, '.env')).mode & 0o777).toBe(0o600);
        const app = Number(/^SERVER_PORT=(\d+)$/m.exec(env())?.[1]);
        expect(app).toBeGreaterThanOrEqual(8100);
        expect(app).toBeLessThan(8200);
        expect(env()).toContain(`REVERB_SERVER_PORT=${String(app + 200)}\n`);
        expect(env()).toContain(`REVERB_PORT=${String(app + 200)}\n`);
        expect(env()).toContain(`APP_URL=http://localhost:${String(app)}\n`);
        expect(env()).toContain('DATABASE_URL=sqlite:storage/database.sqlite\n');
        expect(r.stderr).toContain(`アプリ ${String(app)}・WebSocket ${String(app + 200)}`);

        writeFileSync(join(path, '.env'), env().replace(`APP_KEY=${SECRET}`, 'APP_KEY=changed-in-worktree'));
        const again = wt('setup.sh', main, [path]);
        expect(again.status, again.stderr).toBe(0);
        expect(env()).toContain('APP_KEY=changed-in-worktree\n');
        expect(env()).toContain(`SERVER_PORT=${String(app)}\n`);
    });

    it('2本目の worktree は、1本目と別の待受ポートを取る', () => {
        const { main } = repo();
        const first = wt('create.sh', main, ['chore-16-a']).stdout.trim();
        const second = wt('create.sh', main, ['chore-17-b']).stdout.trim();
        const port = (p: string) => /^SERVER_PORT=(\d+)$/m.exec(readFileSync(join(p, '.env'), 'utf8'))?.[1];
        expect(port(first)).toBeDefined();
        expect(port(second)).toBeDefined();
        expect(port(second)).not.toBe(port(first));
    });

    it('同時に初期化した worktree はアプリと WebSocket の別の組を予約する', async () => {
        const { main, dir } = repo();
        const a = addWorktree(main, 'chore/16-a', '16-a');
        const b = addWorktree(main, 'chore/17-b', '17-b');
        // 候補を選んでから保存する間に、もう一方にも同じ候補を調べさせる。
        const bin = join(dir, 'slow-bin');
        mkdirSync(bin);
        writeFileSync(join(bin, 'lsof'), '#!/bin/sh\nsleep 0.2\nexit 1\n', { mode: 0o755 });
        const output = await initPair(main, [a, b], { PATH: `${bin}:${shellEnv.PATH}` });
        expect(output).not.toContain(SECRET);
        const [one, two] = [a, b].map((path) => {
            const env = readFileSync(join(path, '.env'), 'utf8');
            const app = Number(/^SERVER_PORT=(\d+)$/m.exec(env)?.[1]);
            expect(env).toContain(`REVERB_SERVER_PORT=${String(app + 200)}\n`);
            return app;
        });
        expect(one).not.toBe(two);
    }, 20_000);

    it.each(['awk', 'mv'])('%s が失敗したら元の設定と権限を保ち、次の worktree が予約できる', (command) => {
        const { main, dir } = repo();
        const a = addWorktree(main, 'chore/16-a', '16-a');
        const b = addWorktree(main, 'chore/17-b', '17-b');
        const envFile = join(a, '.env');
        const before = EXAMPLE.replace('APP_KEY=', `APP_KEY=${SECRET}`);
        writeFileSync(envFile, before, { mode: 0o600 });
        const bin = join(dir, 'fail-bin');
        mkdirSync(bin);
        writeFileSync(join(bin, command), '#!/bin/sh\nexit 23\n', { mode: 0o755 });
        const failed = wt('env-init.sh', a, [], { env: { PATH: `${bin}:${BIN}:${process.env['PATH'] ?? ''}` } });
        expect(failed.status).not.toBe(0);
        expect(failed.stdout + failed.stderr).not.toContain(SECRET);
        expect(readFileSync(envFile, 'utf8')).toBe(before);
        expect(statSync(envFile).mode & 0o777).toBe(0o600);
        const candidate = lib(main, 'wt_pick_offset', main, b);
        const next = wt('env-init.sh', b);
        expect(next.status, next.stderr).toBe(0);
        expect(readFileSync(join(b, '.env'), 'utf8')).toContain(`SERVER_PORT=${String(8100 + Number(candidate))}\n`);
    });

    it.each([0o400, 0o640])('保存に成功しても既存設定のアクセス権 %i を維持する', (mode) => {
        const { main } = repo();
        const file = join(main, '.env');
        chmodSync(file, mode);
        const r = wt('env-init.sh', main);
        expect(r.status, r.stderr).toBe(0);
        expect(statSync(file).mode & 0o777).toBe(mode);
    });

    it('既存設定がリンクならリンクと参照先を変更せずに止まる', () => {
        const { main, dir } = repo();
        const file = join(main, '.env');
        const target = join(dir, 'local-settings');
        renameSync(file, target);
        chmodSync(target, 0o600);
        symlinkSync(target, file);
        const before = readFileSync(target, 'utf8');
        const r = wt('env-init.sh', main);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain('通常ファイルにコピー');
        expect(r.stdout + r.stderr).not.toContain(SECRET);
        expect(lstatSync(file).isSymbolicLink()).toBe(true);
        expect(statSync(target).mode & 0o777).toBe(0o600);
        expect(readFileSync(target, 'utf8')).toBe(before);
    });

    it.each(['main', 'worktree'])(
        '同じ %s に同時に初期化が入っても APP_KEY は1回だけ作る',
        async (kind) => {
            const { main, dir } = repo();
            const root = kind === 'main' ? main : addWorktree(main, 'chore/16-a', '16-a');
            writeFileSync(join(root, '.env'), EXAMPLE);
            const calls = join(dir, 'calls');
            const output = await initPair(main, [root, root], { KEY_CALLS: calls });
            expect(readFileSync(calls, 'utf8')).toBe('called\n');
            expect(readFileSync(join(root, '.env'), 'utf8')).toContain('APP_KEY=generated-by-fake-go');
            expect(output).not.toContain('generated-by-fake-go');
        },
        20_000,
    );

    it('APP_KEY の生成に失敗したら変更や新規の設定を残さない', () => {
        const { main } = repo();
        writeFileSync(join(main, '.env'), EXAMPLE);
        const linked = addWorktree(main, 'chore/16-a', '16-a');
        for (const root of [main, linked]) {
            const r = wt('env-init.sh', root, [], { env: { FAIL_KEY: '1' } });
            expect(r.status).toBe(1);
            expect(r.stdout + r.stderr).not.toContain(SECRET);
        }
        expect(readFileSync(join(main, '.env'), 'utf8')).toBe(EXAMPLE);
        expect(existsSync(join(linked, '.env'))).toBe(false);
    });

    it('本体に .env が無ければ雛形から作り、空の APP_KEY を作る', () => {
        const { main } = repo();
        rmSync(join(main, '.env'));
        const r = wt('create.sh', main, ['chore-18-trial']);
        expect(r.status, r.stderr).toBe(0);
        const env = readFileSync(join(r.stdout.trim(), '.env'), 'utf8');
        expect(env).toContain('APP_KEY=generated-by-fake-go\n');
        expect(r.stderr).toContain('.env.example から .env を作った');
    });

    it('本体のクローンでは雛形から .env を作り、待受ポートは既定値のまま', () => {
        const { main } = repo();
        rmSync(join(main, '.env'));
        const r = wt('env-init.sh', main);
        expect(r.status, r.stderr).toBe(0);
        const env = readFileSync(join(main, '.env'), 'utf8');
        expect(env).toContain('SERVER_PORT=8000\n');
        expect(env).toContain('APP_KEY=generated-by-fake-go\n');
        expect(wt('env-init.sh', main).status).toBe(0);
    });

    it('空の WebSocket の資格情報を値を出さずに埋め、やり直しても付け直さない', () => {
        const { main } = repo();
        const path = join(main, '.env');
        writeFileSync(
            path,
            `${readFileSync(path, 'utf8')}REVERB_APP_ID=\nREVERB_APP_KEY=""\nREVERB_APP_SECRET="kept"\n`,
        );
        const r = wt('env-init.sh', main);
        expect(r.status, r.stderr).toBe(0);
        const env = readFileSync(path, 'utf8');
        const id = /^REVERB_APP_ID=([0-9a-f]{32})$/m.exec(env)?.[1];
        const key = /^REVERB_APP_KEY=([0-9a-f]{32})$/m.exec(env)?.[1];
        expect(id).toBeDefined();
        expect(key).toBeDefined();
        expect(key).not.toBe(id);
        expect(env).toContain('REVERB_APP_SECRET="kept"\n');
        expect(r.stderr).not.toContain(id);
        expect(r.stderr).not.toContain(key);
        expect(wt('env-init.sh', main).status).toBe(0);
        expect(readFileSync(path, 'utf8')).toBe(env);
    });

    it('BROADCAST_CONNECTION は log のときだけ reverb に直す', () => {
        const { main } = repo();
        const path = join(main, '.env');
        const base = readFileSync(path, 'utf8');
        writeFileSync(path, `${base}BROADCAST_CONNECTION=log\n`);
        const r = wt('env-init.sh', main);
        expect(r.status, r.stderr).toBe(0);
        expect(readFileSync(path, 'utf8')).toContain('BROADCAST_CONNECTION=reverb\n');
        expect(r.stderr).toContain('log から reverb に直した');

        writeFileSync(path, `${base}BROADCAST_CONNECTION=discard\n`);
        expect(wt('env-init.sh', main).status).toBe(0);
        expect(readFileSync(path, 'utf8')).toContain('BROADCAST_CONNECTION=discard\n');
    });

    it('同じ名前でもう一度呼ぶと、作り直さずに同じパスを返す（冪等）', () => {
        const { main } = repo();
        const first = wt('create.sh', main, ['chore-10-trial']);
        const second = wt('create.sh', main, ['chore-10-trial']);
        expect(second.status, second.stderr).toBe(0);
        expect(second.stdout).toBe(first.stdout);
        expect(second.stderr).toContain('もうある');
    });

    it('種類の無い名前では作らない', () => {
        const { main, home } = repo();
        const r = wt('create.sh', main, ['11-trial']);
        expect(r.status).not.toBe(0);
        expect(r.stdout).toBe('');
        expect(r.stderr).toContain('種類が無い');
        expect(existsSync(join(home, '11-trial'))).toBe(false);
    });

    it('同じ issue 番号の worktree があれば、種類や slug が違っても作らない', () => {
        const { main, home } = repo();
        addWorktree(main, 'feat/12-a', '12-a');
        const r = wt('create.sh', main, ['fix-12-b']);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain('#12 はもう');
        expect(existsSync(join(home, '12-b'))).toBe(false);
    });

    it('番号だけなら、既にあるブランチへ入り直す', () => {
        const { main, home } = repo();
        git(main, 'branch', 'fix/14-bug', 'origin/main');
        const r = wt('create.sh', main, ['14']);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toBe(`${join(home, '14-bug')}\n`);
        expect(git(r.stdout.trim(), 'branch', '--show-current')).toBe('fix/14-bug');
    });

    it('git のフックが用意されなければ、失敗で終わる', () => {
        const { main } = repo();
        const r = wt('create.sh', main, ['chore-15-trial'], { env: { NO_HOOKS: '1' } });
        expect(r.status).not.toBe(0);
        expect(r.stdout).toBe('');
        expect(r.stderr).toContain('git のフックが');
    });
});

describe('1本消す（remove.sh）', { timeout: 15_000 }, () => {
    it('本体と、登録されていないパスは消さない', () => {
        const { dir, main } = repo();
        const stray = join(dir, 'stray');
        mkdirSync(stray);
        expect(wt('remove.sh', main, [main]).status).not.toBe(0);
        expect(wt('remove.sh', main, [stray]).status).not.toBe(0);
        expect(existsSync(join(main, 'README.md'))).toBe(true);
        expect(existsSync(stray)).toBe(true);
        expect(dockerLog(dir)).toBe('');
    });

    it('中でまだプロセスが動いていれば、消さずに PID を出す', async () => {
        const { main } = repo();
        const path = addWorktree(main, 'chore/20-a', '20-a');
        const child = spawn('sleep', ['30'], { cwd: path, env: childEnv(), stdio: 'ignore' });
        try {
            await new Promise((r) => child.once('spawn', r));
            const r = wt('remove.sh', main, ['20-a']);
            expect(r.status).not.toBe(0);
            expect(r.stderr).toContain(`PID: ${String(child.pid)}`);
            expect(existsSync(path)).toBe(true);
        } finally {
            child.kill();
        }
    });

    it('誰も使っていなければ消し、ブランチは残す。無視されたファイル（.env・SQLite）は一緒に消える', () => {
        const { main, dir } = repo();
        const path = addWorktree(main, 'chore/21-a', '21-a');
        writeFileSync(join(path, '.env'), 'x\n');
        mkdirSync(join(path, 'storage'));
        writeFileSync(join(path, 'storage', 'database.sqlite'), '');
        mkdirSync(join(path, '.claude', 'worktrees'), { recursive: true });
        const r = wt('remove.sh', main, ['21-a'], { env: { COMPOSE_PROJECT_NAME: 'app' } });
        expect(r.status, r.stderr).toBe(0);
        expect(dockerLog(dir)).toBe(`${path} 21-a compose down --rmi local -v --remove-orphans\n`);
        expect(existsSync(path)).toBe(false);
        expect(git(main, 'branch', '--list', 'chore/21-a')).toContain('chore/21-a');
    });

    it('追跡外のファイルがあれば消さない（--force を付けない）', () => {
        const { main, dir } = repo();
        const path = addWorktree(main, 'chore/22-a', '22-a');
        writeFileSync(join(path, 'notes.md'), 'x\n');
        expect(wt('remove.sh', main, [path]).status).not.toBe(0);
        expect(existsSync(join(path, 'notes.md'))).toBe(true);
        expect(dockerLog(dir)).toBe('');
    });

    it('Docker が停止中でも警告を出して worktree を消す', () => {
        const { main } = repo();
        const path = addWorktree(main, 'fix/23-a', '23-a');
        const r = wt('remove.sh', main, [path], { env: { DOCKER_OFFLINE: '1' } });
        expect(r.status, r.stderr).toBe(0);
        expect(r.stderr).toContain('Docker の分が残った');
        expect(existsSync(path)).toBe(false);
    });

    it('ロック中や、他の場所で同名のプロジェクトを使っているときは down しない', () => {
        const { main, dir } = repo();
        const path = addWorktree(main, 'fix/24-a', '24-a');
        git(main, 'worktree', 'lock', path);
        expect(wt('remove.sh', main, [path]).status).not.toBe(0);
        git(main, 'worktree', 'unlock', path);
        const env = { CONTAINERS: JSON.stringify({ project: '24-a', dir: main, container: 'other' }) };
        const r = wt('remove.sh', main, [path], { env });
        expect(r.stderr).toContain('Docker の分が残った');
        expect(dockerLog(dir)).toBe('');
    });

    it('本体と同名の worktree や、設定のない古い worktree から本体の Compose を消さない', () => {
        const { main, dir } = repo();
        const same = addWorktree(main, 'wt/app', 'app');
        const old = addWorktree(main, 'wt/old', 'old');
        git(old, 'rm', 'compose.yaml');
        git(old, 'commit', '-q', '-m', 'no compose');
        for (const path of [same, old]) {
            const r = wt('remove.sh', main, [path]);
            expect(r.status, r.stderr).toBe(0);
        }
        expect(dockerLog(dir)).toBe('');
    });
});

describe('マージ済みの片づけ（prune.sh）', { timeout: 15_000 }, () => {
    const prune = (main: string, prs: { branch: string; oid: string }[], args: string[] = [], env = {}) =>
        wt('prune.sh', main, ['--no-fetch', ...args], { env: { ...mergedPrs(prs), ...env } });

    const jsonLines = (rows: object[]) => rows.map((row) => JSON.stringify(row)).join('\n');

    it('消えた worktree だけをラベルで絞る。持ち主不明のものは一覧に残す', () => {
        const { main, home, dir } = repo();
        const live = addWorktree(main, 'fix/25-live', '25-live');
        symlinkSync(join(dir, 'missing'), join(home, 'link'));
        const env = {
            CONTAINERS: jsonLines([
                { project: 'gone', dir: join(home, 'gone'), container: 'aaa' },
                { project: 'gone', dir: join(home, 'gone'), container: 'bbb' },
                { project: '25-live', dir: live, container: 'live' },
                { project: 'app', dir: main, container: 'main' },
                { project: 'another', dir: join(dir, 'another'), container: 'other' },
                { project: 'prefix', dir: `${home}-other/prefix`, container: 'prefix' },
                { project: 'mixed', dir: join(home, 'mixed'), container: 'here' },
                { project: 'mixed', dir: join(dir, 'mixed'), container: 'there' },
                { project: 'link', dir: join(home, 'link'), container: 'link' },
                { project: 'escape', dir: `${home}/../escape`, container: 'escape' },
                { project: 'unknown', dir: '', container: 'unknown' },
            ]),
            VOLUMES: jsonLines([
                { project: 'gone', volume: 'gone_data' },
                { project: 'alone', volume: 'alone_data' },
                { project: 'mixed', volume: 'mixed_data' },
            ]),
            IMAGES: jsonLines([
                { project: 'gone', image: 'sha256:abc' },
                { project: 'old', image: 'sha256:def' },
            ]),
        };
        const plan = prune(main, [], ['--dry-run'], env);
        expect(plan.status, plan.stderr).toBe(0);
        expect(plan.stderr).toContain('消す予定: Docker gone');
        expect(plan.stderr).toContain('gone_data');
        expect(plan.stderr).toContain('alone_data');
        expect(plan.stderr).toContain('sha256:def');
        expect(plan.stderr).toContain('mixed_data');
        expect(plan.stderr).not.toContain('Docker another');
        expect(plan.stderr).not.toContain('Docker prefix');
        expect(plan.stderr).not.toContain('消す予定: Docker mixed');
        expect(dockerLog(dir)).toBe('');
        const r = prune(main, [], [], env);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toBe('');
        expect(dockerLog(dir).trim().split('\n')).toEqual([
            'container rm -f aaa bbb',
            'image rm sha256:abc',
            'volume rm gone_data',
        ]);
    });

    it('Docker の一覧が途中で失敗したら削除せず Git の片づけは続ける', () => {
        const { main, home, dir } = repo();
        const path = addWorktree(main, 'fix/26-a', '26-a');
        const env = {
            CONTAINERS: JSON.stringify({ project: 'gone', dir: join(home, 'gone'), container: 'aaa' }),
            IMAGES: JSON.stringify({ project: 'gone', image: 'sha256:abc' }),
            INSPECT_FAIL: '1',
        };
        const r = prune(main, [{ branch: 'fix/26-a', oid: git(main, 'rev-parse', 'origin/main') }], [], env);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stderr).toContain('Docker の分が残った');
        expect(existsSync(path)).toBe(false);
        expect(dockerLog(dir)).toBe(`${path} 26-a compose down --rmi local -v --remove-orphans\n`);
    });

    it('条件を全部満たすものは、2本続けて消し、ブランチの戻し方を出す', () => {
        const { main } = repo();
        const a = addWorktree(main, 'chore/30-a', '30-a');
        const b = addWorktree(main, 'chore/31-b', '31-b');
        const oid = git(main, 'rev-parse', 'origin/main');
        const r = prune(main, [
            { branch: 'chore/30-a', oid },
            { branch: 'chore/31-b', oid },
        ]);
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(a)).toBe(false);
        expect(existsSync(b)).toBe(false);
        expect(git(main, 'branch', '--list', 'chore/30-a')).toBe('');
        expect(r.stderr).toContain(`git branch chore/30-a ${oid}`);
    });

    it('--dry-run は何も消さない', () => {
        const { main } = repo();
        const a = addWorktree(main, 'chore/32-a', '32-a');
        const r = prune(main, [{ branch: 'chore/32-a', oid: git(main, 'rev-parse', 'origin/main') }], ['--dry-run']);
        expect(r.stderr).toContain('消す予定: worktree');
        expect(existsSync(a)).toBe(true);
        expect(git(main, 'branch', '--list', 'chore/32-a')).toContain('chore/32-a');
    });

    it('追跡外のファイルがあれば、dry-run でも「消す予定」にせず、理由つきで残す', () => {
        const { main } = repo();
        const a = addWorktree(main, 'chore/33-a', '33-a');
        writeFileSync(join(a, 'AGENTS.md'), 'x\n');
        const prs = [{ branch: 'chore/33-a', oid: git(main, 'rev-parse', 'origin/main') }];
        for (const args of [['--dry-run'], []]) {
            const r = prune(main, prs, args);
            expect(r.stderr).toContain('残す chore/33-a');
            expect(r.stderr).toContain('AGENTS.md');
            expect(existsSync(a)).toBe(true);
        }
    });

    it('マージ済みの PR の head より後にコミットがあれば残す', () => {
        const { main } = repo();
        const a = addWorktree(main, 'chore/34-a', '34-a');
        const oid = git(main, 'rev-parse', 'origin/main');
        git(a, 'commit', '-q', '--allow-empty', '-m', 'after merge');
        const r = prune(main, [{ branch: 'chore/34-a', oid }]);
        expect(r.stderr).toContain('head より後にコミットがある');
        expect(existsSync(a)).toBe(true);
    });

    it('GitHub に問い合わせられなければ、ブランチは何も消さない', () => {
        const { main } = repo();
        const a = addWorktree(main, 'chore/35-a', '35-a');
        const r = prune(main, [{ branch: 'chore/35-a', oid: git(main, 'rev-parse', 'origin/main') }], [], {
            GH_FAIL: '1',
        });
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain('何も消さない');
        expect(existsSync(a)).toBe(true);
    });

    it('detached HEAD の worktree は、origin/main に取り込み済みなら消し、無いコミットを持つなら残す', () => {
        const { main, home } = repo();
        const merged = join(home, 'merged');
        const local = join(home, 'local');
        git(main, 'worktree', 'add', '-q', '--detach', merged, 'origin/main');
        git(main, 'worktree', 'add', '-q', '--detach', local, 'origin/main');
        git(local, 'commit', '-q', '--allow-empty', '-m', 'only here');
        const r = prune(main, []);
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(merged)).toBe(false);
        expect(existsSync(local)).toBe(true);
        expect(r.stderr).toContain('origin/main に無い');
    });
});

describe('pull の後の片づけ（.husky/post-merge）', { timeout: 15_000 }, () => {
    const HOOK = join(REPO_ROOT, '.husky', 'post-merge');
    const hook = (cwd: string, env: Record<string, string> = {}) =>
        sh(cwd, 'sh', ['-e', HOOK], { env: { CI: '', SKIP_WT_PRUNE: '', ...env } });
    const log = (main: string) => join(main, '.git', 'wt-prune.log');
    const fakePrune = (main: string, body: string) => {
        mkdirSync(join(main, 'scripts', 'worktree'), { recursive: true });
        writeFileSync(join(main, 'scripts', 'worktree', 'prune.sh'), body);
    };
    async function waitFor(main: string, text: string): Promise<string> {
        for (let i = 0; i < 100; i++) {
            const s = existsSync(log(main)) ? readFileSync(log(main), 'utf8') : '';
            if (s.includes(text)) return s;
            await new Promise((r) => setTimeout(r, 100));
        }
        return existsSync(log(main)) ? readFileSync(log(main), 'utf8') : '';
    }

    it('worktree の中の pull では何もしない', () => {
        const { main } = repo();
        const a = addWorktree(main, 'chore/40-a', '40-a');
        expect(hook(a).status).toBe(0);
        expect(existsSync(log(main))).toBe(false);
    });

    it('SKIP_WT_PRUNE=1 なら本体でも起動しない', () => {
        const { main } = repo();
        const r = sh(main, 'sh', ['-es', '--', HOOK], {
            input: 'trap wait EXIT\n. "$1"\n',
            env: { CI: '', SKIP_WT_PRUNE: '1' },
        });
        expect(r.status).toBe(0);
        expect(existsSync(log(main))).toBe(false);
    });

    it('片づけの終わりを待たずに抜け、結果はログに残る', async () => {
        const { main } = repo();
        fakePrune(main, 'sleep 3\necho slow-prune-done\n');
        const started = Date.now();
        expect(hook(main).status).toBe(0);
        expect(Date.now() - started).toBeLessThan(2000);
        expect(await waitFor(main, 'slow-prune-done')).toContain('slow-prune-done');
    });

    it('片づけを利用者のシェル経由で起こす（gh のアカウントの切り替えを通す）', async () => {
        const { main } = repo();
        fakePrune(main, 'echo "gh=$GH_CONFIG_DIR"\n');
        const userShell = join(main, 'user-shell');
        writeFileSync(userShell, '#!/bin/sh\nexport GH_CONFIG_DIR=from-user-shell\nexec /bin/sh "$@"\n', {
            mode: 0o755,
        });
        expect(hook(main, { SHELL: userShell }).status).toBe(0);
        expect(await waitFor(main, 'gh=')).toContain('gh=from-user-shell');
    });
});

describe('rebase の pull の後の片づけ（.husky/post-rewrite）', { timeout: 15_000 }, () => {
    const log = (main: string) => join(main, '.git', 'wt-prune.log');

    /** husky の代わりに、本物の .husky/post-merge と post-rewrite を `sh -e` で呼ぶ入口を置く。片づけは偽物。 */
    function withHooks(main: string) {
        mkdirSync(join(main, '.husky', '_'), { recursive: true });
        for (const name of ['post-merge', 'post-rewrite']) {
            writeFileSync(join(main, '.husky', name), readFileSync(join(REPO_ROOT, '.husky', name)));
            writeFileSync(
                join(main, '.husky', '_', name),
                `#!/bin/sh\nexec sh -e "$(dirname "$0")/../${name}" "$@"\n`,
                {
                    mode: 0o755,
                },
            );
        }
        mkdirSync(join(main, 'scripts', 'worktree'), { recursive: true });
        writeFileSync(join(main, 'scripts', 'worktree', 'prune.sh'), 'echo prune-ran\n');
    }

    async function waitForLog(main: string): Promise<string> {
        for (let i = 0; i < 50; i++) {
            if (existsSync(log(main))) {
                const s = readFileSync(log(main), 'utf8');
                if (s.includes('prune-ran')) return s;
            }
            await new Promise((r) => setTimeout(r, 100));
        }
        return existsSync(log(main)) ? readFileSync(log(main), 'utf8') : '';
    }

    const env = { CI: '', SKIP_WT_PRUNE: '' };
    const GIT_AS_T = 'git -c user.name=t -c user.email=t@example.com';

    it('push していないコミットがあって早送りにならない pull でも片づけが走る', async () => {
        const { dir, main } = repo();
        withHooks(main);
        const other = join(dir, 'other');
        git(dir, 'clone', '-q', join(dir, 'origin.git'), other);
        git(other, 'commit', '-q', '--allow-empty', '-m', 'upstream');
        git(other, 'push', '-q', 'origin', 'main');
        git(main, 'commit', '-q', '--allow-empty', '-m', 'local only');
        const r = sh(main, 'sh', ['-c', `${GIT_AS_T} pull -q --rebase origin main`], { env });
        expect(r.status, r.stderr).toBe(0);
        expect(git(main, 'log', '-1', '--format=%s', 'HEAD~1')).toBe('upstream');
        expect(await waitForLog(main)).toContain('prune-ran');
    });

    it('amend では走らない', async () => {
        const { main } = repo();
        withHooks(main);
        const r = sh(main, 'sh', ['-c', `${GIT_AS_T} commit -q --amend -m x`], { env });
        expect(r.status, r.stderr).toBe(0);
        await new Promise((res) => setTimeout(res, 300));
        expect(existsSync(log(main))).toBe(false);
    });
});
