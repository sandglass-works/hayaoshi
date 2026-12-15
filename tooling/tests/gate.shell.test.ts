/**
 * 品質ゲートの部品をシェルで起こして確かめる。
 *
 * - レーンの中で前の工程が落ちて最後が通っても、レーンは非0で終わる（step の変数が local でないと消える）
 * - Node の版が違えば、工程を起こす前に落ちる
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vite-plus/test';
import { CHILD_TIMEOUT_MS, childEnv } from '../testing/child-env.ts';
import { readSource, REPO_ROOT } from '../testing/sources.ts';

const TMP = mkdtempSync(join(tmpdir(), 'hayaoshi-gate-test-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const bash = (script: string, env: Record<string, string> = {}) =>
    spawnSync('bash', ['-c', script], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: childEnv(env),
        timeout: CHILD_TIMEOUT_MS,
    });

describe('PR のブランチ名（.github/workflows/ci.yml）', () => {
    // CI の判定をそのまま bash で動かす。
    const script = readSource('.github/workflows/ci.yml').match(/HEAD_REF: .+\n +run: \|\n((?: .*\n)+)/)?.[1];
    if (!script) throw new Error('HEAD_REF を受け取る run が見つからない');

    it.each(['fix/12-empty-list', 'dependabot/npm_and_yarn/example-1', 'alert-autofix-2', 'alert-autofix-123'])(
        '%s を通す',
        (ref) => {
            const result = bash(script, { HEAD_REF: ref });
            expect(result.status, result.stdout).toBe(0);
        },
    );

    it.each(['fix/empty-list', 'alert-autofix-', 'alert-autofix-x', 'alert-autofix-2-extra', 'xalert-autofix-2'])(
        '%s を拒否する',
        (ref) => {
            const result = bash(script, { HEAD_REF: ref });
            expect(result.status).toBe(1);
            expect(result.stdout).toContain(ref);
        },
    );
});

describe('step（scripts/lib/gate-step.sh）', () => {
    it('前の工程が落ちて最後が通るレーンは非0で終わり、呼ぶ側の変数を書き換えない', () => {
        const r = bash(
            [
                `LOGDIR=${TMP}`,
                '. scripts/lib/gate-step.sh',
                'rc=0; name=keep; start=keep',
                'step first false || rc=1',
                'step last true || rc=1',
                'echo "rc=$rc name=$name start=$start"',
                'exit $rc',
            ].join('\n'),
        );
        expect(r.status).toBe(1);
        expect(r.stdout).toContain('rc=1 name=keep start=keep');
        expect(readFileSync(join(TMP, 'first.rc'), 'utf8').trim()).toBe('1');
        expect(readFileSync(join(TMP, 'last.rc'), 'utf8').trim()).toBe('0');
    });
});

describe('Node の版の検査（scripts/lib/gate-node.sh）', () => {
    const fakeNode = (version: string) => {
        const dir = mkdtempSync(join(TMP, 'node-'));
        writeFileSync(join(dir, 'node'), `#!/bin/sh\necho ${version}\n`);
        chmodSync(join(dir, 'node'), 0o755);
        return dir;
    };
    const check = (version: string) =>
        bash('. scripts/lib/gate-node.sh; check_node_version .nvmrc', { PATH: `${fakeNode(version)}:/usr/bin:/bin` });
    const want = readFileSync(join(REPO_ROOT, '.nvmrc'), 'utf8').trim();

    it('メジャー版が違えば落ちる', () => {
        const r = check('v22.0.0');
        expect(r.status).toBe(1);
        expect(r.stderr).toContain(`必要: ${want}`);
    });

    it('同じメジャーでもセキュリティ修正前の版は落ちる', () => {
        expect(check('v26.14.0').status).toBe(1);
    });

    it('.nvmrc の版なら通る', () => {
        expect(check(`v${want}`).status).toBe(0);
    });
});
