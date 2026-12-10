import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkWorkflowText, checkWorkflowsDir } from './check-workflows.mjs';

const rootDir = fileURLToPath(new URL('..', import.meta.url));

function workflow(job: string): string {
  return `name: t\non: push\njobs:\n  build:\n${job
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n')}\n    steps:\n      - run: echo ok\n`;
}

describe('check:workflows', () => {
  it('本 repo 的 workflow 全部通過', () => {
    const { files, errors } = checkWorkflowsDir(`${rootDir}.github/workflows`, rootDir);
    expect(files.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  it.each([
    'runs-on: ubuntu-latest',
    'runs-on: [ubuntu-24.04]',
    'runs-on: ubuntu-26.04-arm',
    'runs-on: macos-26-intel',
    'runs-on:\n  labels: windows-latest',
    'strategy:\n  matrix:\n    os: [ubuntu-latest, macos-latest]\nruns-on: ${{ matrix.os }}',
  ])('接受 GitHub-hosted：%s', (job) => {
    expect(checkWorkflowText(workflow(job))).toEqual([]);
  });

  it.each([
    ['self-hosted', 'runs-on: self-hosted'],
    ['self-hosted 大小寫', 'runs-on: Self-Hosted'],
    ['陣列含 self-hosted', 'runs-on: [self-hosted, linux, x64]'],
    ['labels 含 self-hosted', 'runs-on:\n  labels: [self-hosted]'],
    ['非官方標籤', 'runs-on: my-runner'],
    ['付費 larger runner', 'runs-on: macos-latest-large'],
    ['付費 larger runner（xlarge）', 'runs-on: macos-15-xlarge'],
    ['已退役標籤', 'runs-on: macos-13'],
    ['runner group', 'runs-on:\n  group: private-pool\n  labels: ubuntu-latest'],
    ['無法判定的運算式', 'runs-on: ${{ inputs.runner }}'],
    [
      'matrix 含 self-hosted',
      'strategy:\n  matrix:\n    os: [ubuntu-latest, self-hosted]\nruns-on: ${{ matrix.os }}',
    ],
    [
      'matrix include 含非官方標籤',
      'strategy:\n  matrix:\n    include:\n      - os: build-box\nruns-on: ${{ matrix.os }}',
    ],
    ['缺少 runs-on', 'name: no-runner'],
  ])('拒絕 %s', (_name, job) => {
    expect(checkWorkflowText(workflow(job)).length).toBeGreaterThan(0);
  });

  it('可重用 workflow 的呼叫 job 不需要 runs-on', () => {
    const text = 'on: push\njobs:\n  call:\n    uses: ./.github/workflows/other.yml\n';
    expect(checkWorkflowText(text)).toEqual([]);
  });

  it('CI 的 concurrency 依事件分組：PR 用編號、push 用 run_id', () => {
    const ci = readFileSync(`${rootDir}.github/workflows/ci.yml`, 'utf8');
    const group = /^\s*group:\s*(.+)$/m.exec(ci)?.[1] ?? '';
    expect(group).toContain("format('pr-{0}', github.event.pull_request.number)");
    expect(group).toContain("format('push-{0}', github.run_id)");
    expect(group).not.toContain('head_ref');
  });

  it('YAML 解析失敗時拒絕', () => {
    expect(checkWorkflowText('jobs: [unclosed').length).toBeGreaterThan(0);
  });
});
