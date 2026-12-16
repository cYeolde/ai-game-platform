import { performance } from 'node:perf_hooks';

const required = ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL'];
const config = Object.fromEntries(required.map((name) => [name, process.env[name]?.trim()]));
const missing = required.filter((name) => !config[name]);
const timeoutMs = 30_000;

// Synthetic 64 × 64 red PNG for checking that pixels affect the answer.
const redPng = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeUlEQVR4nO3PQQkAMAzAwHqpf1+TMRF7HINABFzm7H7dcEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFj10w7eEPBGyWVAAAAABJRU5ErkJggg==';

function responsesEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  const hostname = url.hostname.replace(/\.$/, '');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || hostname.endsWith('.example')) {
    throw new Error('invalid_api_base_url');
  }
  const prefix = url.pathname.replace(/\/+$/, '');
  if (prefix.endsWith('/v1/responses')) {
    url.pathname = prefix;
  } else {
    url.pathname = prefix.endsWith('/v1') ? `${prefix}/responses` : `${prefix}/v1/responses`;
  }
  return url;
}

function readResponseText(body) {
  if (body?.object !== 'response' || typeof body.status !== 'string' || !Array.isArray(body.output)) {
    return null;
  }
  return body.output
    .filter((item) => item?.type === 'message' && item.role === 'assistant' && Array.isArray(item.content))
    .flatMap((item) => item.content)
    .filter((part) => part?.type === 'output_text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('')
    .trim();
}

async function probe(endpoint, name, content, expected) {
  const startedAt = performance.now();
  const signal = AbortSignal.timeout(timeoutMs);
  let result;
  let httpStatus;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.OPENAI_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: config.OPENAI_MODEL,
        input: [{ role: 'user', content }],
        max_output_tokens: 1024,
        store: false,
      }),
      redirect: 'error',
      signal,
    });
    httpStatus = response.status;

    if (!response.ok) {
      await response.body?.cancel();
      result = 'http_error';
    } else {
      const body = await response.json();
      const answer = readResponseText(body);
      if (answer === null) result = 'invalid_response_shape';
      else if (body.status !== 'completed') result = 'response_not_completed';
      else result = answer.toUpperCase() === expected ? 'passed' : 'unexpected_response';
    }
  } catch (error) {
    if (signal.aborted) result = 'timeout';
    else if (error instanceof SyntaxError) result = 'invalid_json';
    else result = 'network_error';
  }

  console.log(JSON.stringify({
    probe: name,
    result,
    http_status: httpStatus ?? null,
    latency_ms: Math.round(performance.now() - startedAt),
  }));
  return result === 'passed';
}

async function main() {
  if (missing.length > 0) {
    console.log(JSON.stringify({ result: 'missing_environment', variables: missing }));
    return 2;
  }

  let endpoint;
  try {
    endpoint = responsesEndpoint(config.OPENAI_BASE_URL);
  } catch {
    console.log(JSON.stringify({ result: 'invalid_environment', variables: ['OPENAI_BASE_URL'] }));
    return 2;
  }

  const textPassed = await probe(endpoint, 'text', [
    { type: 'input_text', text: 'Reply with exactly TEXT_OK and nothing else.' },
  ], 'TEXT_OK');

  const imagePassed = await probe(endpoint, 'image', [
    { type: 'input_text', text: 'Identify the dominant color in this image. Reply with exactly RED, BLUE, or GREEN.' },
    { type: 'input_image', image_url: `data:image/png;base64,${redPng}`, detail: 'low' },
  ], 'RED');

  return textPassed && imagePassed ? 0 : 1;
}

process.exitCode = await main();
