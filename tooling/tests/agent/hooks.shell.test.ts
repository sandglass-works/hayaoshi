/**
 * PreToolUse のフックを、settings.json と同じ入口（run.sh → pre-tool-use.ts）で子プロセスとして流して確かめる。
 * 判定そのものの表（MUST_DENY / MUST_ALLOW）は hooks.test.ts。
 */
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { hookOutput, ROOT, runHook } from './helpers.ts';

describe('入口（run.sh → pre-tool-use.ts）', () => {
    const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command }, cwd: ROOT });

    it('止めるときは deny だけを返す', () => {
        const { stdout, status } = runHook(bash('gh pr merge 12'));
        expect(status).toBe(0);
        const out = hookOutput(stdout);
        expect(out.hookSpecificOutput?.permissionDecision).toBe('deny');
        expect(out.hookSpecificOutput?.permissionDecisionReason).toMatch(/人/);
    });

    it('止めないときは allow を返さない', () => {
        const { stdout, status } = runHook(bash('git status'));
        expect(status).toBe(0);
        expect(stdout).not.toMatch(/"allow"/);
    });

    it.each([
        ['JSON でない', 'not json'],
        ['空', ''],
        ['道具名が無い', { tool_input: {} }],
        ['引用符が閉じていない', bash('echo "x')],
    ])('壊れた入力（%s）は何も出さずに exit 0', (_, input) => {
        expect(runHook(input)).toEqual({ stdout: '', status: 0 });
    });

    it('Write で規約の paths に当たると、その規約を載せる', () => {
        const { stdout } = runHook({
            tool_name: 'Write',
            tool_input: { file_path: `${ROOT}/.github/workflows/x.yml` },
            cwd: ROOT,
        });
        expect(hookOutput(stdout).hookSpecificOutput?.additionalContext).toContain('.claude/rules/workflows.md');
    });

    it('Bash で規約の paths に当たると、セッションで1回だけ載せる', () => {
        const session = `test-${process.pid}-${Date.now()}`;
        const input = { ...bash('sed -n 1,5p .github/workflows/ci.yml'), session_id: session };
        try {
            expect(hookOutput(runHook(input).stdout).hookSpecificOutput?.additionalContext).toContain('workflows.md');
            expect(runHook(input).stdout).toBe('');
        } finally {
            rmSync(join(tmpdir(), `claude-rule-${session}-workflows`), { force: true });
        }
    });

    it('メモリへ書くときは置き場の確かめを additionalContext だけで載せ、許可の判断を返さない', () => {
        const { stdout, status } = runHook({
            tool_name: 'Write',
            tool_input: { file_path: '/tmp/u/.claude/projects/-tmp-u-app/memory/a.md' },
            cwd: ROOT,
        });
        expect(status).toBe(0);
        const out = hookOutput(stdout).hookSpecificOutput;
        expect(out?.additionalContext).toContain('メモリへ書こうとしている');
        expect(out?.permissionDecision).toBeUndefined();
    });
});
