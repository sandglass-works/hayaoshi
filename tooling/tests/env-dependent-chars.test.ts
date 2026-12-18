/**
 * 画面に出る文言に、絵文字と環境依存文字を書かない（CLAUDE.md の「画面の作り方」）。
 *
 * - 絵文字は OS・ブラウザで絵柄が変わる。字形を持たないフォントでは □ になる
 * - 色を周りの文字に合わせられず、行の高さ・幅も揃わない。読み上げでは名前（「白いチェックマーク」など）が読まれる
 * - 丸数字・ローマ数字・組文字・単位記号は、Shift_JIS で書き出す先で化けるか落ちる
 *
 * アイコンや記号が要るときは SVG の部品で描く（`resources/js/components/`）。
 *
 * 判定の範囲: `\p{Emoji}` は使わない（`#`・`*`・数字まで当たる）。絵として描かれうる文字 `\p{Extended_Pictographic}` に、
 * それに入らない国旗の材料・絵文字にする合図（U+FE0F）・キーキャップ（U+20E3）・ローマ数字・丸数字・Dingbats（チェックやバツ）・
 * 組文字と単位記号を足す。許すのは `© ® ™` と、JIS の通常の記号（※ → × ○ ● ★ ・ 〜 など。どれも範囲に入らない）。
 * このファイル自身に当たらないよう、範囲は `\u{…}` の書き方だけで書く。
 *
 * 見るのは画面に文字が届くファイル（画面・テンプレート・Go のアプリのコード）。テストは外す（利用者の入力の見本として絵文字を使う）。
 */
import { describe, expect, it } from 'vite-plus/test';
import { lineOf, trackedTextFiles } from '../testing/sources.ts';

const FORBIDDEN =
    /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{FE0F}\u{20E3}\u{2160}-\u{217F}\u{2460}-\u{24FF}\u{2700}-\u{27BF}\u{3200}-\u{33FF}]/gu;

/** `Extended_Pictographic` に入るが、表記として使ってよいもの。 */
const ALLOWED = new Set(['\u{00A9}', '\u{00AE}', '\u{2122}']);

const SCREEN_FILE =
    /^(?:resources|handlers|services|models|routes|bootstrap|events|commands)\/.+\.(?:tsx?|html|css|go)$/;
const TEST_FILE = /(?:\.test\.tsx?|_test\.go)$/;

export function envCharOffenders(files: readonly { rel: string; text: string }[]): string[] {
    return files.flatMap(({ rel, text }) =>
        [...text.matchAll(FORBIDDEN)]
            .filter((m) => !ALLOWED.has(m[0]))
            .map(
                (m) => `${rel}:${lineOf(text, m.index)}（U+${(m[0].codePointAt(0) ?? 0).toString(16).toUpperCase()}）`,
            ),
    );
}

const one = (text: string) => envCharOffenders([{ rel: 'x.tsx', text }]);

describe('画面の文言に絵文字と環境依存文字を書かない', () => {
    const files = trackedTextFiles().filter(({ rel }) => SCREEN_FILE.test(rel) && !TEST_FILE.test(rel));

    it('走査が空振りしていない', () => {
        expect(files.length).toBeGreaterThan(20);
        expect(files.some(({ rel }) => rel.endsWith('.tsx'))).toBe(true);
        expect(files.some(({ rel }) => rel.endsWith('.go'))).toBe(true);
        // 絵文字・Dingbats・丸数字・ローマ数字・組文字・単位記号・国旗・異体字セレクタ
        for (const sample of ['\u{1F525}', '\u{2705}', '\u{2714}', '\u{2460}', '\u{2160}', '\u{3231}', '\u{3314}']) {
            expect(one(`<p>${sample}</p>`), sample).toHaveLength(1);
        }
        expect(one('\u{1F1EF}\u{1F1F5}')).toHaveLength(2);
        expect(one('\u{26A0}\u{FE0F}')).toHaveLength(2);
        expect(one('a\n<p>\u{2705}</p>')).toEqual(['x.tsx:2（U+2705）']);
        // 許すもの: 表記の記号と JIS の通常の記号
        expect(one('\u{00A9} \u{00AE} \u{2122} ※ → × ○ ● ★ ☆ ・ 〜 # * 1')).toEqual([]);
    });

    it('画面に文字が届くファイルに無い', () => {
        expect(
            envCharOffenders(files),
            '絵文字・環境依存文字が入っている。アイコンは SVG の部品で描き、丸数字は数字に、組文字・単位記号は普通の文字（（株）・kg）に直す',
        ).toEqual([]);
    });
});
