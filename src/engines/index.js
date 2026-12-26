// Three ways to run the same agent with the same tools. AGENT_ENGINE picks one.
// Each takes { llm, tools, ctx, system, history, userText, onStep, onText } and returns the same shape.
import { runAgent } from '../agent.js';

export const ENGINES = ['loop', 'langgraph', 'claude-sdk'];

// The frameworks are loaded only when chosen, so the default app stays small and quick to start.
export function createEngine(config = {}, loaders = {}) {
  const name = config.agentEngine || 'loop';
  if (name === 'loop') return { name, run: runAgent };
  const load = {
    langgraph: loaders.langgraph ?? (async () => (await import('./langgraph.js')).runLangGraph),
    'claude-sdk': loaders['claude-sdk'] ?? (async () => (await import('./claude-sdk.js')).createClaudeSdkRunner(config))
  }[name];
  let ready;
  return { name, run: async (input) => (await (ready ??= load()))(input) };
}
