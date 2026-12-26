// The agent as a LangGraph state machine: model -> tools -> model, until the model answers.
// It uses the same router and tools as the default loop, so limits, fallback and tracing still apply.
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { GIVE_UP, MAX_STEPS, safeArgs } from '../agent.js';

const append = { reducer: (all, more) => all.concat(more), default: () => [] };
const replace = (initial) => ({ reducer: (_, next) => next, default: () => initial });

const State = Annotation.Root({
  messages: Annotation(append),
  used: Annotation(append),
  sources: Annotation(append),
  stats: Annotation(replace({ steps: 0, tokens: 0, cost: 0, provider: null, model: null, approvalId: null })),
  answer: Annotation(replace(null))
});

export async function runLangGraph({ llm, tools, ctx, system, history = [], userText, maxSteps = MAX_STEPS, onStep, onText }) {
  async function model(state) {
    const reply = await llm.chat({ messages: state.messages, tools: tools.definitions, onText });
    const stats = {
      ...state.stats,
      steps: state.stats.steps + 1,
      tokens: state.stats.tokens + reply.promptTokens + reply.completionTokens,
      cost: state.stats.cost + reply.cost,
      provider: reply.provider,
      model: reply.model
    };
    const calls = reply.message.tool_calls ?? [];
    if (!calls.length) return { stats, answer: reply.message.content };
    return { stats, messages: [{ role: 'assistant', content: reply.message.content ?? '', tool_calls: calls }] };
  }

  async function act(state) {
    const messages = [];
    const used = [];
    const sources = [];
    let { approvalId } = state.stats;
    for (const call of state.messages.at(-1).tool_calls) {
      const args = safeArgs(call.function.arguments);
      onStep?.(call.function.name);
      const result = await tools.run(call.function.name, args, ctx);
      used.push({ name: call.function.name, args });
      for (const hit of result.results ?? []) sources.push(hit.source);
      approvalId = result.approval_id ?? approvalId;
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
    return { messages, used, sources, stats: { ...state.stats, approvalId } };
  }

  const graph = new StateGraph(State)
    .addNode('model', model)
    .addNode('tools', act)
    .addEdge(START, 'model')
    .addConditionalEdges('model', (state) => (state.answer === null ? 'tools' : END), ['tools', END])
    .addConditionalEdges('tools', (state) => (state.stats.steps < maxSteps ? 'model' : END), ['model', END])
    .compile();

  const end = await graph.invoke(
    { messages: [{ role: 'system', content: system }, ...history, { role: 'user', content: userText }] },
    { recursionLimit: maxSteps * 2 + 2 }
  );
  return { answer: end.answer ?? GIVE_UP, used: end.used, sources: [...new Set(end.sources)], ...end.stats };
}
