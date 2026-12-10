import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// AGENTS.md「標準指令」表格列出的指令都必須存在。

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const agents = readFileSync(`${rootDir}AGENTS.md`, 'utf8');
const pkg = JSON.parse(readFileSync(`${rootDir}package.json`, 'utf8')) as {
  scripts: Record<string, string>;
};

const section = agents.split('## 標準指令')[1]?.split('\n## ')[0] ?? '';
const commands = [...section.matchAll(/^\|\s*`(npm [^`]+)`\s*\|/gm)].map((match) => match[1]);

describe('AGENTS.md 標準指令', () => {
  it('表格至少列出 npm ci 與 npm run verify', () => {
    expect(commands).toContain('npm ci');
    expect(commands).toContain('npm run verify');
  });

  it.each(commands)('%s 存在', (command) => {
    if (command === 'npm ci') {
      expect(existsSync(`${rootDir}package-lock.json`)).toBe(true);
      return;
    }
    const script = /^npm run (\S+)$/.exec(command ?? '')?.[1];
    expect(script, `無法解析指令：${command}`).toBeDefined();
    expect(Object.keys(pkg.scripts)).toContain(script);
  });
});
