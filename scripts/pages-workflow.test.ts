import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// CP1-07：GitHub Pages 發布 workflow 的規格（cp1-intel-greybox §5 CP1-07、AGENTS.md 公開 repo 規則）。

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const text = readFileSync(`${rootDir}.github/workflows/pages.yml`, 'utf8');

type Step = { uses?: string; run?: string; with?: Record<string, unknown>; id?: string };
type Job = {
  'runs-on': string;
  needs?: string;
  if?: string;
  permissions?: Record<string, string>;
  environment?: { name: string; url?: string };
  steps: Step[];
};
const workflow = parse(text) as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  concurrency: { group: string; 'cancel-in-progress': boolean };
  jobs: Record<string, Job>;
};
const jobs = workflow.jobs;
const build = jobs['build'] as Job;
const deploy = jobs['deploy'] as Job;
const uses = (job: Job) => job.steps.flatMap((step) => (step.uses ? [step.uses] : []));

describe('pages.yml', () => {
  it('只在 push 到 main 與手動觸發時執行；沒有 PR 觸發', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['push', 'workflow_dispatch']);
    expect(workflow.on['push']).toEqual({ branches: ['main'] });
    expect(text).not.toMatch(/pull_request/);
  });

  it('deploy job 只在 main 發布：從其他分支手動觸發時 if 條件不成立，只會跑 build', () => {
    expect(deploy.if).toBe("github.ref == 'refs/heads/main'");
    expect(deploy.needs).toBe('build');
    expect(build.if).toBeUndefined();
    // 只有 deploy job 會發布
    const deploying = Object.entries(jobs)
      .filter(([, job]) => uses(job).some((action) => action.startsWith('actions/deploy-pages@')))
      .map(([id]) => id);
    expect(deploying).toEqual(['deploy']);
  });

  it('deploy job 使用 github-pages environment', () => {
    expect(deploy.environment?.name).toBe('github-pages');
  });

  it('最小權限：預設 contents: read；只有 deploy job 有 pages: write 與 id-token: write', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(build.permissions).toEqual({ contents: 'read' });
    expect(deploy.permissions).toEqual({ pages: 'write', 'id-token': 'write' });
  });

  it('同一時間只跑一份發布', () => {
    expect(workflow.concurrency.group).toBe('pages');
    expect(workflow.concurrency['cancel-in-progress']).toBe(false);
  });

  it('只用 GitHub-hosted runner 與官方 Pages actions', () => {
    for (const job of Object.values(jobs)) expect(job['runs-on']).toBe('ubuntu-latest');
    expect(uses(build).some((action) => action.startsWith('actions/upload-pages-artifact@'))).toBe(
      true,
    );
    expect(uses(deploy).map((action) => action.split('@')[0])).toEqual([
      'actions/configure-pages',
      'actions/deploy-pages',
    ]);
    const all = Object.values(jobs).flatMap(uses);
    for (const action of all) expect(action).toMatch(/^actions\/[\w-]+@v\d+$/);
  });

  it('build job 用 npm run build:pages，上傳 apps/web/dist', () => {
    expect(build.steps.map((step) => step.run).filter(Boolean)).toEqual([
      'npm ci',
      'npm run build:pages',
    ]);
    const upload = build.steps.find((step) =>
      step.uses?.startsWith('actions/upload-pages-artifact@'),
    );
    expect(upload?.with).toEqual({ path: 'apps/web/dist' });
  });
});

describe('build:pages 指令', () => {
  const rootPkg = JSON.parse(readFileSync(`${rootDir}package.json`, 'utf8')) as {
    scripts: Record<string, string>;
  };
  const webPkg = JSON.parse(readFileSync(`${rootDir}apps/web/package.json`, 'utf8')) as {
    scripts: Record<string, string>;
  };

  it('根目錄轉給 web workspace；web 以 base /frontline-signal/ 建置', () => {
    expect(rootPkg.scripts['build:pages']).toBe('npm run build:pages -w @frontline-signal/web');
    expect(webPkg.scripts['build:pages']).toBe(
      'tsc -p tsconfig.json && vite build --base /frontline-signal/',
    );
  });

  it('一般 build 與 dev 不帶子路徑', () => {
    expect(webPkg.scripts['build']).not.toContain('--base');
    expect(webPkg.scripts['dev']).toBe('vite');
  });
});
