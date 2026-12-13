import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const poolSize = '12';
export const script = readFileSync(new URL('../homepage/homepage.lua', import.meta.url));

// The Lua device replaces the ANS-104 signature. Pin the unsigned execution
// base from the local bytes and the plan tag, independently of the serving node.
// This is the stock httpsig@1.0 unsigned ID (the constant "ao" is public).
export function homepageBase(plan) {
  const digest = createHash('sha256').update(script).digest('base64');
  const fields = [
    '"ao-body-key": data',
    `"category-pool-size": ${poolSize}`,
    `"content-digest": sha-256=:${digest}:`,
    '"content-type": application/lua',
    '"device": lua@5.3a',
    `"plan": ${plan}`,
    '"@signature-params": ("ao-body-key" "category-pool-size" "content-digest" "content-type" "device" "plan");alg="hmac-sha256";keyid="hmac:constant:ao"',
  ];
  return createHmac('sha256', 'ao').update(fields.join('\n')).digest('base64url');
}
