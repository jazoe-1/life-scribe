import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { AiError, type ModelConfig } from '@life/ai';

const blocked = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(address, prefix, 'ipv4');
const ipv6Public = new BlockList();
ipv6Public.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
] as const)
  blocked.addSubnet(address, prefix, 'ipv6');

export function publicImageAddress(address: string): boolean {
  const family = isIP(address);
  return family === 4
    ? !blocked.check(address, 'ipv4')
    : family === 6 && ipv6Public.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

// This uses a pinned DNS answer for the actual socket, including each redirect.
// No provider Authorization header is forwarded to the image host.
export async function downloadGeneratedImage(
  raw: string,
  config: ModelConfig,
  redirects = 0,
): Promise<Buffer> {
  if (redirects > 3) throw new AiError('IMAGE_DOWNLOAD_REJECTED');
  let url: URL;
  let base: URL;
  try {
    url = new URL(raw);
    base = new URL(config.imageBaseUrl!);
  } catch {
    throw new AiError('IMAGE_DOWNLOAD_REJECTED');
  }
  const local = config.imageAllowLocalDownloads === true && url.origin === base.origin;
  const allowed = new Set([
    base.host.toLowerCase(),
    ...(config.imageDownloadHosts ?? []).map((host) => host.toLowerCase()),
  ]);
  if (
    url.username ||
    url.password ||
    url.hash ||
    !allowed.has(url.host.toLowerCase()) ||
    (!local && (url.protocol !== 'https:' || (url.port && url.port !== '443'))) ||
    (local && !['http:', 'https:'].includes(url.protocol))
  )
    throw new AiError('IMAGE_DOWNLOAD_REJECTED');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await lookup(hostname, { all: true }).catch(() => {
        throw new AiError('IMAGE_DOWNLOAD_REJECTED');
      });
  if (!addresses.length || (!local && addresses.some((item) => !publicImageAddress(item.address))))
    throw new AiError('IMAGE_DOWNLOAD_REJECTED');
  const address = addresses[0]!;
  const response = await new Promise<{ data?: Buffer; redirect?: string }>((resolve, reject) => {
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'GET',
        family: address.family,
        lookup: (_host, _options, callback) => callback(null, address.address, address.family),
        headers: { Accept: 'image/png,image/jpeg,image/webp' },
      },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0)) {
          const location = res.headers.location;
          res.destroy();
          if (!location) reject(new AiError('IMAGE_DOWNLOAD_REJECTED'));
          else {
            try {
              resolve({ redirect: new URL(location, url).href });
            } catch {
              reject(new AiError('IMAGE_DOWNLOAD_REJECTED'));
            }
          }
          return;
        }
        if (res.statusCode !== 200 || Number(res.headers['content-length'] ?? 0) > 10000000) {
          res.destroy();
          reject(new AiError('INVALID_GENERATED_IMAGE'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 10000000) {
            res.destroy(new AiError('INVALID_GENERATED_IMAGE'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ data: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    const timer = setTimeout(() => req.destroy(new AiError('IMAGE_UNAVAILABLE')), 20000);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end();
  });
  return response.redirect
    ? downloadGeneratedImage(response.redirect, config, redirects + 1)
    : response.data!;
}
