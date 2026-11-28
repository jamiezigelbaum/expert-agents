import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { OperationError } from '../packages/runtime/src/core/operation-error.ts';

// The worker runs as its own user and reads only its own workspace roots. An agent's
// attachments (Telegram uploads staged under media/inbound/) live in the agent's gateway
// workspace, which the worker cannot see: every such ingest used to fail with a bare
// HTTP 404 (2026-11-28). The plugin runs in the gateway, beside the file, so it
// reads the file itself and sends it to the worker.

/** Matches the worker's PAGE_INGEST_SENT_FILE_MAX_BYTES. */
export const SENT_FILE_MAX_BYTES = 200_000_000;

/**
 * library_ingest start naming a file in the calling agent's own workspace: the same params
 * with the file sent inline. Anything else (no agent workspace, a path not there) is returned
 * unchanged for the worker's own workspace roots.
 */
export async function inlineAgentWorkspaceFile(
  params: Record<string, unknown>,
  workspaceDir: string | undefined,
): Promise<Record<string, unknown>> {
  const path = params.workspace_relative_path;
  if (params.action !== 'start' || typeof path !== 'string' || !path.trim() || !workspaceDir) return params;
  if (isAbsolute(path)) return params;
  let root: string;
  try { root = await realpath(workspaceDir); } catch { return params; }
  // Contained by name; a staged attachment may be a link to the gateway's media store.
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (!rel || rel.split(sep).includes('..') || isAbsolute(rel)) return params;
  const info = await stat(target).catch(() => undefined);
  if (!info) return params;
  if (info.isDirectory()) {
    throw new OperationError('invalid_params', 'A folder in your own workspace cannot be ingested in one start; start each file on its own.');
  }
  if (!info.isFile()) return params;
  if (info.size > SENT_FILE_MAX_BYTES) {
    throw new OperationError('page_ingest_too_large', `The file is ${Math.round(info.size / 1e6)} MB; files from your workspace can be at most ${SENT_FILE_MAX_BYTES / 1e6} MB. Use a gs:// original or a URL.`);
  }
  const { workspace_relative_path: _omit, ...rest } = params;
  const content = await readFile(target);
  return { ...rest, file: { name: basename(target), content_base64: content.toString('base64') } };
}
