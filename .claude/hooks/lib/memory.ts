/**
 * エージェントのメモリ（`~/.claude/projects/<名前>/memory/`）へ書く直前に、置き場の確かめを載せる。
 *
 * なぜ要るか: 「メモリにはこのマシン・この人だけのことを置き、全員に効く決まりはリポジトリへ」は、
 * 指示書の1行と skill `claude-config` だけでは守られない。メモリ機能には「覚えたことはメモリへ」という
 * 組み込みの指示があり、「覚えておいて」と言われたエージェントは skill を開く前にそちらへ書く。
 * メモリは clone・人・マシンの間で共有されず、一度きりの経緯を書くと索引が毎セッション読み込まれて文脈だけ食う。
 * 書く瞬間はこのフックでしか捕まえられない。
 *
 * 止めずに知らせるだけにする。手元のパス・個人の好みはメモリが正しい置き場で、止めると正しい書き込みまで回り道になる。
 * `permissionDecision` は返さない（入口の pre-tool-use.ts が additionalContext だけを出す）。
 *
 * 何を拾うか: Write 系は書き込み先のパス。Bash は書き込みらしいもの（リダイレクト先・`tee`・`cp`・`mv`・`touch`・
 * `sed -i`・`perl -i` の引数）だけで、読む（`cat`・`ls`）と消す（`rm`。移した後の片づけ）では黙る。
 */
import type { SimpleCommand } from './shell.ts';

const MEMORY_DIR = /(?:^|\/)\.claude\/projects\/[^/]+\/memory(?:\/|$)/;

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const COPYING_VERBS = new Set(['tee', 'cp', 'mv', 'touch', 'install']);
const IN_PLACE_VERBS = new Set(['sed', 'perl']);

export const MEMORY_NOTICE = [
    'エージェントのメモリへ書こうとしている。書く前に置き場を確かめる（このフックは止めない）:',
    '- メモリに置くのは、このマシン・この人にしか意味の無いこと（手元のパス・インストールの癖・個人の好み）と、public なリポジトリに書けないことだけ。',
    '- このリポジトリで作業する誰にでも効くこと（「今後は〜する」という決まり・手順・事実）は、メモリではなくリポジトリへ書く。置き場は skill `claude-config` の順に決める。食い違ったらリポジトリが正。',
    '- その対応でしか使わないこと（今回の経緯・日付つきの出来事・作業中の決めごと）と、リポジトリ・指示書に既にあることも書かない。書くなら、他の対応でも使える言い回しにする。',
    '- 既にメモリへ書いてしまったなら、リポジトリへ移してメモリ側を消す。',
    '- 報告では「メモリに保存した」で済ませず、どこへ書いたか（メモリに残したならその理由）を1行で言う。',
].join('\n');

export function isMemoryPath(path: string): boolean {
    return MEMORY_DIR.test(path);
}

function writesMemory(command: SimpleCommand): boolean {
    if (command.redirectTargets.some(isMemoryPath)) return true;
    const [verb, ...args] = command.argv;
    const name = verb?.split('/').pop();
    if (name === undefined) return false;
    if (COPYING_VERBS.has(name)) return args.some(isMemoryPath);
    if (IN_PLACE_VERBS.has(name)) return args.some((a) => /^-\w*i/.test(a)) && args.some(isMemoryPath);
    return false;
}

/** メモリへ書く操作なら載せる文を返す。そうでなければ `undefined`。 */
export function memoryNotice(
    tool: string,
    toolInput: Record<string, unknown>,
    commands: readonly SimpleCommand[] | undefined,
): string | undefined {
    if (WRITE_TOOLS.has(tool)) {
        const target = toolInput['file_path'] ?? toolInput['notebook_path'];
        return typeof target === 'string' && isMemoryPath(target) ? MEMORY_NOTICE : undefined;
    }
    if (tool === 'Bash' && commands?.some(writesMemory)) return MEMORY_NOTICE;
    return undefined;
}
