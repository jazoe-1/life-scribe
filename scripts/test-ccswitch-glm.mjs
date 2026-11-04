const baseUrl = (process.env.CCSWITCH_BASE_URL || 'http://127.0.0.1:15721/v1').replace(/\/$/, '');
const model = process.env.CCSWITCH_MODEL || 'glm-5';
const apiKey = process.env.CCSWITCH_API_KEY || 'PROXY_MANAGED';

async function request(path, init) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!response.ok) throw new Error(`${response.status} ${JSON.stringify(body)}`);
  return body;
}

try {
  const models = await request('/models');
  const available = Array.isArray(models.data) ? models.data.map((item) => item.id).join(', ') : 'unknown';
  const completion = await request('/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 32,
      messages: [{ role: 'user', content: '请只回复：ccswitch-glm-ok' }],
    }),
  });
  const content = completion.choices?.[0]?.message?.content ?? '';
  console.log(JSON.stringify({ ok: true, baseUrl, model, availableModels: available, content }, null, 2));
} catch (error) {
  console.error(`CC Switch GLM smoke test failed: ${error instanceof Error ? error.message : String(error)}`);
  console.error(`Expected a running local proxy at ${baseUrl}.`);
  process.exitCode = 1;
}
