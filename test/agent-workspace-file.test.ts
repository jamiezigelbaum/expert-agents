import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import plugin, { type NativeTool } from '../src/native-plugin.ts';
import { inlineAgentWorkspaceFile } from '../src/agent-workspace-file.ts';

// An agent's attachment lives in its own gateway workspace, which the worker cannot read.
// The plugin sends it inline; on 2026-11-28 every such ingest failed with a bare HTTP 404.

let dir: string;
let workspace: string;
let outside: string;
const pdf = new TextEncoder().encode('%PDF-1.4 fixture');

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agent-workspace-file-'));
  workspace = join(dir, 'agents', 'expert');
  outside = join(dir, 'media');
  await mkdir(join(workspace, 'media', 'inbound', 'staged'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(workspace, 'media', 'inbound', 'staged', 'letter.pdf'), pdf);
  await writeFile(join(outside, 'stored.pdf'), pdf);
  await symlink(join(outside, 'stored.pdf'), join(workspace, 'media', 'inbound', 'linked.pdf'));
  await writeFile(join(dir, 'secret.pdf'), pdf);
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

describe('library_ingest of a file in the agent\'s own workspace', () => {
  test('is sent inline instead of named by a path the worker cannot see', async () => {
    const params = { action: 'start', workspace_relative_path: 'media/inbound/staged/letter.pdf', title: 'Letter', dry_run: false, approval_id: 'owner-1' };
    expect(await inlineAgentWorkspaceFile(params, workspace)).toEqual({
      action: 'start', title: 'Letter', dry_run: false, approval_id: 'owner-1',
      file: { name: 'letter.pdf', content_base64: Buffer.from(pdf).toString('base64') },
    });
  });

  test('a staged link to the gateway media store is followed', async () => {
    const out = await inlineAgentWorkspaceFile({ action: 'start', workspace_relative_path: 'media/inbound/linked.pdf' }, workspace);
    expect(out.file).toEqual({ name: 'linked.pdf', content_base64: Buffer.from(pdf).toString('base64') });
  });

  test('a path outside the workspace, a missing one, status calls and no workspace go to the worker unchanged', async () => {
    for (const params of [
      { action: 'start', workspace_relative_path: '../../secret.pdf' },
      { action: 'start', workspace_relative_path: join(dir, 'secret.pdf') },
      { action: 'start', workspace_relative_path: 'experts/history/talks' },
      { action: 'status', job_id: 'j1' },
    ]) {
      expect(await inlineAgentWorkspaceFile(params, workspace)).toBe(params);
    }
    const params = { action: 'start', workspace_relative_path: 'media/inbound/staged/letter.pdf' };
    expect(await inlineAgentWorkspaceFile(params, undefined)).toBe(params);
  });

  test('a folder in the agent workspace is refused by name', async () => {
    await expect(inlineAgentWorkspaceFile({ action: 'start', workspace_relative_path: 'media/inbound' }, workspace)).rejects.toMatchObject({ code: 'invalid_params' });
  });

  test('the registered tool sends the file to the worker', async () => {
    const bodies: Array<Record<string, any>> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ status: 'dry_run', policy: { expert_agents_control_plane_only: true, raw_runtime_secrets_exposed: false } });
    }) as unknown as typeof globalThis.fetch;
    try {
      let ingest: NativeTool['execute'] | undefined;
      plugin.register({
        pluginConfig: { domainExpert: { enabled: true, baseUrl: 'http://127.0.0.1:8040/v1' } },
        registerTool: (tool) => {
          const resolved = typeof tool === 'function' ? tool({ senderIsOwner: true, agentId: 'expert', workspaceDir: workspace }) : tool;
          if (resolved.name === 'library_ingest') ingest = resolved.execute;
        },
      });
      const result = await ingest!('call-1', { action: 'start', domain_id: 'history', workspace_relative_path: 'media/inbound/staged/letter.pdf' });
      expect(result.isError).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(bodies).toEqual([{ tool: 'library_ingest', params: { action: 'start', domain_id: 'history', file: { name: 'letter.pdf', content_base64: Buffer.from(pdf).toString('base64') } } }]);
  });
});
