/**
 * 画面確認のブラウザ（Playwright MCP）の登録と設定を、リポジトリだけで決めていること。
 * 手元のユーザー設定に頼ると、別のマシンで clone したときに既定の headed で起動し、窓が人の作業の前面に出る。
 */
import { describe, expect, it } from 'vite-plus/test';
import { read, settings } from './helpers.ts';

const CONFIG = '.claude/playwright-mcp.json';

interface McpJson {
    readonly mcpServers: Record<string, { command: string; args: string[] }>;
}

const mcp = () => JSON.parse(read('.mcp.json')) as McpJson;

/** `.codex/config.toml` の `[mcp_servers.playwright]` の `args` の2つ目（`/bin/sh -c` に渡す文）。 */
function codexScript(): string | undefined {
    const m = /^\[mcp_servers\.playwright\]\n(?:.*\n)*?args = \[\s*'-c',\s*'([^']+)',?\s*\]/m.exec(
        read('.codex/config.toml'),
    );
    return m?.[1];
}

describe('Playwright MCP の設定はリポジトリにある', () => {
    it('設定ファイルで headless と headless shell を明示する（MCP の既定は headed）', () => {
        const { browser } = JSON.parse(read(CONFIG)) as {
            browser: {
                browserName: string;
                launchOptions: { headless: boolean; channel: string; args: string[] };
                contextOptions: { locale: string; timezoneId: string };
            };
        };
        expect(browser.browserName).toBe('chromium');
        expect(browser.launchOptions.headless).toBe(true);
        expect(browser.launchOptions.channel).toBe('chromium-headless-shell');
        expect(browser.launchOptions.args).toContain('--lang=ja-JP');
        expect(browser.contextOptions).toEqual({ locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    });

    it('Claude Code の登録は、作業ツリーの設定ファイルを固定の版で読む', () => {
        const server = mcp().mcpServers['playwright'];
        expect(server?.command).toBe('/bin/sh');
        expect(server?.args[0]).toBe('-c');
        const script = server?.args[1] ?? '';
        expect(script).toContain('git rev-parse --show-toplevel');
        expect(script).toContain('cd "$HOME"');
        expect(script).toMatch(/@playwright\/mcp@\d+\.\d+\.\d+ /);
        expect(script).not.toContain('@latest');
        expect(script).toContain(`--config "$r/${CONFIG}"`);
        expect(script).toContain('--image-responses omit');
    });

    it('Codex の登録は Claude Code と同じ起動コマンド', () => {
        expect(codexScript()).toBe(mcp().mcpServers['playwright']?.args[1]);
    });

    it('.mcp.json を承認し、同じブラウザを二重に起こすプラグイン版を切る', () => {
        const s = settings() as unknown as {
            enabledMcpjsonServers?: string[];
            enabledPlugins?: Record<string, boolean>;
        };
        expect(s.enabledMcpjsonServers).toContain('playwright');
        expect(s.enabledPlugins?.['playwright@claude-plugins-official']).toBe(false);
    });

    it('見終えたら閉じる操作を確認で止めない', () => {
        expect(settings().permissions.allow).toContain('mcp__playwright__browser_close');
    });
});
