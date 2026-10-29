import { readFile, stat } from 'node:fs/promises';
import { z } from 'zod';
import { feeResolutionRequestSchema } from '@life/core';

try {
  const [command, ...args] = process.argv.slice(2);
  const token = process.env.BILLING_ADMIN_TOKEN ?? '';
  if (!/^[A-Za-z0-9_-]{64,128}$/.test(token)) throw new Error('BILLING_ADMIN_TOKEN_REQUIRED');
  const base = new URL(process.env.BILLING_API_URL || `http://127.0.0.1:${process.env.PORT ?? 4000}`);
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !(
      ['https:'].includes(base.protocol) ||
      (base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))
    )
  )
    throw new Error('INVALID_BILLING_API_URL');
  const ownerSchema = z.string().regex(/^[a-f0-9]{64}$/);
  const jobSchema = z.string().min(1).max(100);
  let route = '/internal/billing';
  let body: unknown;
  if (command === 'list' && args.length <= 1) {
    if (args[0]) route += `?${new URLSearchParams({ after: args[0] })}`;
  } else if (command === 'show' && args.length === 2) {
    route += `/${ownerSchema.parse(args[0])}/${encodeURIComponent(jobSchema.parse(args[1]))}`;
  } else if (command === 'resolve' && args.length === 1) {
    if ((await stat(args[0]!)).size > 10000) throw new Error('INVALID_BILLING_ADMIN_INPUT');
    const input = z
      .object({ owner: ownerSchema, jobId: jobSchema, resolution: feeResolutionRequestSchema })
      .strict()
      .parse(JSON.parse(await readFile(args[0]!, 'utf8')));
    route += `/${input.owner}/${encodeURIComponent(input.jobId)}/resolve`;
    body = input.resolution;
  } else throw new Error('USAGE_billing:admin_list_[cursor]_OR_show_owner_job_OR_resolve_file.json');
  const url = new URL(`${base.pathname.replace(/\/$/, '')}${route}`, base.origin);
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = (await response.json()) as { error?: string };
  if (!response.ok)
    throw new Error(
      result.error && /^[A-Z0-9_]{1,80}$/.test(result.error) ? result.error : 'ADMIN_REQUEST_FAILED',
    );
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
  const message =
    error instanceof Error && /^[A-Za-z0-9_:.[\] -]{1,180}$/.test(error.message)
      ? error.message
      : 'INVALID_BILLING_ADMIN_INPUT_OR_CONNECTION';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
