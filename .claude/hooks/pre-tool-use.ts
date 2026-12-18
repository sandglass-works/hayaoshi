/**
 * PreToolUse のフックの入口。止める判定（checks/）と、メモリの置き場の確かめ（lib/memory.ts）・
 * 触ったパスの規約（lib/rules.ts）の注入を1回の起動で行う。
 *
 * 1本にまとめているのは、Bash を呼ぶたびに Node を何本も起こさないため。判定ごとのテストは checks/ の単位で持つ。
 *
 * 作法（.claude/rules/agent-tooling.md にもある）:
 *   - 止めるときは `permissionDecision: "deny"` だけを返す。`"allow"` は返さない（通常の許可の流れを飛ばすため）。
 *   - 判定できないとき（入力が壊れている・解析できない・部品が読めない）は何も出さずに終わる＝素通り。
 *     フックの故障で日常の作業が全部止まる方が害が大きい。最後の砦は settings.json の deny。
 *   - 終了コードは常に 0（2 は PreToolUse では「ブロック」の意味になる）。
 */
import { readFileSync } from 'node:fs';
import type { HookInput } from './lib/types.ts';

async function main(): Promise<string | undefined> {
    const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput;
    const tool = input.tool_name;
    if (typeof tool !== 'string') return undefined;
    const toolInput = input.tool_input ?? {};
    const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : process.cwd();

    const { commandsOf } = await import('./lib/shell.ts');
    const { CHECKS } = await import('./checks/index.ts');
    const command = typeof toolInput['command'] === 'string' ? toolInput['command'] : undefined;
    const commands = tool === 'Bash' && command !== undefined ? commandsOf(command) : undefined;
    if (tool === 'Bash' && commands === undefined) return undefined;

    for (const check of CHECKS) {
        let reason: string | undefined;
        try {
            reason = check({ tool, toolInput, cwd, commands });
        } catch {
            continue;
        }
        if (reason !== undefined) {
            return JSON.stringify({
                hookSpecificOutput: {
                    hookEventName: 'PreToolUse',
                    permissionDecision: 'deny',
                    permissionDecisionReason: reason,
                },
            });
        }
    }

    const { memoryNotice } = await import('./lib/memory.ts');
    const notices = [
        memoryNotice(tool, toolInput, commands),
        await rulesContext(tool, toolInput, cwd, input.session_id, commands),
    ].filter((n): n is string => n !== undefined);
    const context = notices.length > 0 ? notices.join('\n\n') : undefined;
    return context === undefined
        ? undefined
        : JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: context } });
}

async function rulesContext(
    tool: string,
    toolInput: Record<string, unknown>,
    cwd: string,
    sessionId: string | undefined,
    commands: ReturnType<typeof import('./lib/shell.ts').commandsOf>,
): Promise<string | undefined> {
    const path = await import('node:path');
    const { workTreeOf } = await import('./lib/repo.ts');
    const rules = await import('./lib/rules.ts');
    if (tool === 'Write') {
        const file = toolInput['file_path'];
        if (typeof file !== 'string') return undefined;
        const abs = path.resolve(cwd, file);
        const root = workTreeOf(path.dirname(abs))?.root;
        const rel = root === undefined ? undefined : rules.relativeToRoot(root, abs);
        if (root === undefined || rel === undefined) return undefined;
        const hits = rules.rulesFor(rules.loadRules(root), [rel]);
        return hits.length > 0 ? rules.formatRules(hits) : undefined;
    }
    if (tool === 'Bash' && commands) {
        const root = workTreeOf(cwd)?.root;
        if (root === undefined) return undefined;
        const words = commands.flatMap((c) => [...c.argv.slice(1), ...c.redirectTargets]).filter(rules.looksLikePath);
        const rels = words.map((w) => rules.relativeToRoot(root, path.resolve(cwd, w)));
        const hits = rules.rulesFor(
            rules.loadRules(root),
            rels.filter((r): r is string => r !== undefined),
        );
        const fresh = rules.firstTimeInSession(hits, sessionId);
        return fresh.length > 0 ? rules.formatRules(fresh) : undefined;
    }
    return undefined;
}

main().then(
    (out) => {
        if (out !== undefined) process.stdout.write(out);
    },
    () => undefined,
);
