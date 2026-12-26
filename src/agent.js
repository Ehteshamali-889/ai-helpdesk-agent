// The agent: a loop. Model asks for a tool -> we run it -> model sees the result -> repeat.
export const MAX_STEPS = 5;
export const GIVE_UP = 'I could not finish this request. I can create a ticket so a person helps you.';

export function safeArgs(text) {
  try {
    const parsed = JSON.parse(text || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function runAgent({ llm, tools, ctx, system, history = [], userText, maxSteps = MAX_STEPS, onStep, onText }) {
  const messages = [{ role: 'system', content: system }, ...history, { role: 'user', content: userText }];
  const used = [];
  const sources = new Set();
  const stats = { steps: 0, tokens: 0, cost: 0, provider: null, model: null, approvalId: null };

  while (stats.steps < maxSteps) {
    stats.steps += 1;
    const reply = await llm.chat({ messages, tools: tools.definitions, onText });
    stats.provider = reply.provider;
    stats.model = reply.model;
    stats.tokens += reply.promptTokens + reply.completionTokens;
    stats.cost += reply.cost;

    const calls = reply.message.tool_calls ?? [];
    if (!calls.length) return { answer: reply.message.content, used, sources: [...sources], ...stats };

    messages.push({ role: 'assistant', content: reply.message.content ?? '', tool_calls: calls });
    for (const call of calls) {
      const args = safeArgs(call.function.arguments);
      onStep?.(call.function.name);
      const result = await tools.run(call.function.name, args, ctx);
      used.push({ name: call.function.name, args });
      for (const hit of result.results ?? []) sources.add(hit.source);
      if (result.approval_id) stats.approvalId = result.approval_id;
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  return { answer: GIVE_UP, used, sources: [...sources], ...stats };
}
