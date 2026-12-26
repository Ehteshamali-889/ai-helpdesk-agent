// Command line choices for "npm run eval". One run measures exactly one model, so runs can be compared.
import { parseArgs } from 'node:util';

export function readOptions(args) {
  const { values } = parseArgs({
    args,
    options: { provider: { type: 'string' }, model: { type: 'string' }, 'judge-model': { type: 'string' }, judge: { type: 'boolean' } }
  });
  return { provider: values.provider, model: values.model, judgeModel: values['judge-model'], judge: Boolean(values.judge || values['judge-model']) };
}

// Without a fallback list: if the chosen model fails, the case fails instead of silently using another one.
export function pickProvider(providers, { provider, model } = {}) {
  const found = provider ? providers.find((p) => p.name === provider) : providers[0];
  if (!found) throw new Error(provider ? `No API key for provider "${provider}"` : 'Add at least one API key to .env first');
  return { ...found, model: model || found.model };
}
