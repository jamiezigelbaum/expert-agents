import {
  createDomainExpertWorker,
  domainExpertAnnasConfigFromEnv,
  domainExpertGoogleConfigFromEnv,
  domainExpertNotionConfigFromEnv,
  domainExpertRootsFromEnv,
  PAGE_INGEST_SENT_FILE_MAX_BYTES,
} from './index.ts';
import { agentRoutingConfigFromEnv } from '../../core/agent-routing.ts';
import {
  resolveWorkerBindHost,
  warnIfWorkerAuthDisabled,
  withWorkerBearerAuth,
  workerAuthTokenFromEnv,
  workerClientGrantsFromEnv,
} from '../http.ts';

export function resolveDomainExpertBindHostFromEnv(env: Record<string, string | undefined> = process.env): string {
  return resolveWorkerBindHost(env, ['EXPERT_AGENTS_DOMAIN_EXPERT_HOST']);
}

function main(): void {
  const port = parsePort(process.env.EXPERT_AGENTS_DOMAIN_EXPERT_PORT ?? '8040');
  const hostname = resolveDomainExpertBindHostFromEnv(process.env);
  const authToken = workerAuthTokenFromEnv(process.env);
  const clients = workerClientGrantsFromEnv(process.env);
  const roots = domainExpertRootsFromEnv(process.env);
  const agentRouting = agentRoutingConfigFromEnv(process.env);
  const worker = createDomainExpertWorker({
    roots,
    agentRouting,
    google: domainExpertGoogleConfigFromEnv(process.env),
    annas: domainExpertAnnasConfigFromEnv(process.env),
    notion: domainExpertNotionConfigFromEnv(process.env),
    ...(process.env.EXPERT_AGENTS_DOMAIN_EXPERT_DATA_DIR
      ? { dataDir: process.env.EXPERT_AGENTS_DOMAIN_EXPERT_DATA_DIR }
      : {}),
  });
  warnIfWorkerAuthDisabled('domain expert worker', authToken, hostname);

  Bun.serve({
    hostname,
    port,
    // library_ingest `file` carries a whole attachment base64 in JSON (index.ts
    // PAGE_INGEST_SENT_FILE_MAX_BYTES); Bun's 128 MiB default would refuse it before auth.
    maxRequestBodySize: Math.ceil(PAGE_INGEST_SENT_FILE_MAX_BYTES * 4 / 3) + 1_000_000,
    fetch: withWorkerBearerAuth(worker.fetch, { authToken, clients }),
  });

  console.log(`Expert Agents domain expert worker listening on http://${hostname}:${port}/v1`);
  console.log(
    roots.length > 0
      ? `Configured domain expert workspace roots: ${roots.map((root) => root.rootId).join(', ')}.`
      : 'No workspace roots configured; workspace file tools and workspace ingests are disabled until EXPERT_AGENTS_DOMAIN_EXPERT_ROOTS_JSON is set. Serving is unaffected.',
  );
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('EXPERT_AGENTS_DOMAIN_EXPERT_PORT must be an integer from 1 to 65535.');
  }
  return port;
}

if (import.meta.main) {
  main();
}
