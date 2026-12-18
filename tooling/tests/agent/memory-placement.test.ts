/**
 * メモリへ書く直前に置き場の確かめを載せる（.claude/hooks/lib/memory.ts）。止めないので、見るのは「載る／黙る」と
 * 「許可の判断を返さない」。入口（run.sh）を通した確かめは hooks.shell.test.ts。
 */
import { describe, expect, it } from 'vite-plus/test';
import { MEMORY_NOTICE, memoryNotice } from '../../../.claude/hooks/lib/memory.ts';
import { commandsOf } from '../../../.claude/hooks/lib/shell.ts';
import { ROOT, settings } from './helpers.ts';

const MEMORY = '/tmp/u/.claude/projects/-tmp-u-dev-app/memory';

interface Case {
    readonly tool?: string;
    readonly input: string | Record<string, unknown>;
}

function notice({ tool = 'Bash', input }: Case): string | undefined {
    const toolInput = typeof input === 'string' ? { command: input } : input;
    const commands = tool === 'Bash' ? commandsOf(String(toolInput['command'])) : undefined;
    return memoryNotice(tool, toolInput, commands);
}

const MUST_NOTIFY: readonly Case[] = [
    { tool: 'Write', input: { file_path: `${MEMORY}/feedback-commit-style.md` } },
    { tool: 'Edit', input: { file_path: `${MEMORY}/MEMORY.md` } },
    { tool: 'MultiEdit', input: { file_path: `${MEMORY}/MEMORY.md` } },
    { tool: 'NotebookEdit', input: { notebook_path: `${MEMORY}/x.ipynb` } },
    { input: `cat >> ${MEMORY}/MEMORY.md <<'EOF'\n- x\nEOF` },
    { input: 'echo x > ~/.claude/projects/-r/memory/a.md' },
    { input: "printf '%s\\n' x | tee -a ~/.claude/projects/-r/memory/a.md" },
    { input: "sed -i '' 's/a/b/' ~/.claude/projects/-r/memory/a.md" },
    { input: `cp notes.md ${MEMORY}/notes.md` },
    { input: `mv ${MEMORY}/a.md ${MEMORY}/b.md` },
    { input: `touch ${MEMORY}/new.md` },
];

const MUST_SILENT: readonly Case[] = [
    { tool: 'Write', input: { file_path: `${ROOT}/CLAUDE.md` } },
    { tool: 'Write', input: { file_path: `${ROOT}/docs/memory/notes.md` } },
    { tool: 'Write', input: { file_path: '/tmp/u/.claude/projects/-r/session.jsonl' } },
    { tool: 'Read', input: { file_path: `${MEMORY}/MEMORY.md` } },
    { input: `cat ${MEMORY}/MEMORY.md` },
    { input: 'ls ~/.claude/projects/-r/memory/' },
    { input: `rm ${MEMORY}/old.md` },
    { input: `sed -n 1,5p ${MEMORY}/MEMORY.md` },
    { input: `grep -rn x ${MEMORY}` },
    { input: 'echo hi > /tmp/x' },
    { input: `echo "${MEMORY}/a.md" > /tmp/x` },
];

describe('メモリへの書き込みに置き場の確かめを載せる', () => {
    it.each(MUST_NOTIFY.map((c) => [JSON.stringify(c.input), c] as const))('載せる: %s', (_, c) => {
        expect(notice(c)).toBe(MEMORY_NOTICE);
    });

    it.each(MUST_SILENT.map((c) => [`${c.tool ?? 'Bash'} ${JSON.stringify(c.input)}`, c] as const))(
        '黙る: %s',
        (_, c) => {
            expect(notice(c)).toBeUndefined();
        },
    );

    it('文に置き場の決め方が入っている', () => {
        expect(MEMORY_NOTICE).toContain('リポジトリへ書く');
        expect(MEMORY_NOTICE).toContain('その対応でしか使わないこと');
        expect(MEMORY_NOTICE).toContain('claude-config');
    });

    it('settings.json の PreToolUse が Write 系と Bash で入口を呼ぶ', () => {
        const groups = settings().hooks['PreToolUse'] ?? [];
        const matchers = groups
            .filter((g) => g.hooks.some((h) => h.command.includes('pre-tool-use.ts')))
            .flatMap((g) => (g.matcher ?? '').split('|'));
        for (const tool of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash']) expect(matchers).toContain(tool);
    });
});
