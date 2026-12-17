import { parse } from 'acorn';
import { validateGame } from '../../apps/worker/src/validator.js';

const send = globalThis.fetch;
let injected = false;

console.info('Acceptance fault driver enabled');
globalThis.fetch = async (url, options) => {
  const response = await send(url, options);
  if (!response.ok || !String(url).endsWith('/responses') || typeof options?.body !== 'string') return response;
  const body: { instructions?: string; input: [{ content: [{ text: string }] }] } = JSON.parse(options.body);
  if (!body.instructions?.startsWith('You are the Coder.')) return response;
  const input: { repair?: { diagnostics?: { code: string }[] }; design: { asset?: { id: string } } } =
    JSON.parse(body.input[0].content[0].text);
  if (injected) {
    if (input.repair?.diagnostics?.some(({ code }) => code === 'SMOKE_UPDATE_EXCEPTION')) {
      console.info('Acceptance fault repair sent to real Responses');
    }
    return response;
  }
  if (input.repair) return response;
  const payload: { status?: string; output?: { role: string; content?: { type: string; text?: string }[] }[] } =
    await response.clone().json();
  const parts = payload.output?.flatMap((item) => item.role === 'assistant' ? item.content ?? [] : [])
    .filter((item) => item.type === 'output_text');
  if (parts?.length !== 1 || !parts[0]?.text || payload.status !== 'completed') return response;
  const source = parts[0].text.trim();
  const assetId = input.design.asset?.id ?? null;
  if (validateGame(source, assetId).length) return response;
  const program = parse(source, { ecmaVersion: 2022 });
  const registration = program.body.at(-1);
  if (registration?.type !== 'ExpressionStatement' || registration.expression.type !== 'CallExpression') return response;
  const spec = registration.expression.arguments[0];
  if (spec?.type !== 'ObjectExpression') return response;
  const update = spec.properties.find((item) => item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === 'update');
  if (update?.type !== 'Property' || !('body' in update.value) || update.value.body.type !== 'BlockStatement') return response;
  const position = update.value.body.start + 1;
  const altered = source.slice(0, position) + '\nconst smokeAcceptanceFault = null; smokeAcceptanceFault.missing;\n' + source.slice(position);
  if (validateGame(altered, assetId).length) throw Error('Injected candidate must pass static validation');
  parts[0].text = altered;
  injected = true;
  await response.body?.cancel();
  console.info('Acceptance fault injected into a real Coder candidate');
  return Response.json(payload, { status: response.status });
};
