// The same tools, driven by the Claude Agent SDK. The SDK speaks Anthropic's Messages API, so it can use
// Anthropic itself or any compatible gateway. OpenRouter has free models and needs no card.
// The SDK starts its own program, so this engine is for a normal server or your PC, not a serverless host.
import { z } from 'zod';
import { GIVE_UP, MAX_STEPS } from '../agent.js';
import { BudgetError, LlmUnavailableError } from '../llm.js';

const SERVER = 'helpdesk';
const SHAPES = {
  search_policies: { query: z.string() },
  get_order: { order_id: z.number().int() },
  create_ticket: { subject: z.string() },
  refund_order: { order_id: z.number().int(), reason: z.string() }
};
// The child process gets only what it needs: never the database address or other keys.
const KEEP = ['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'TEMP', 'TMP'];

export function sdkEnvironment({ claudeSdk }, env = process.env) {
  const { baseUrl, token, model } = claudeSdk;
  const child = Object.fromEntries(KEEP.filter((k) => env[k]).map((k) => [k, env[k]]));
  Object.assign(child, {
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: token,
    ANTHROPIC_API_KEY: '',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // Offer the shop tools directly, without the SDK's tool search.
    ENABLE_TOOL_SEARCH: 'false'
  });
  for (const name of ['OPUS', 'SONNET', 'HAIKU']) child[`ANTHROPIC_DEFAULT_${name}_MODEL`] = model;
  return child;
}

const transcript = (history, userText) =>
  history.length
    ? `Conversation so far:\n${history.map((m) => `${m.role}: ${m.content}`).join('\n')}\n\nNew message from the customer:\n${userText}`
    : userText;

// The package name is built at run time so serverless bundlers do not pack its large program.
const loadSdk = () => import(['@anthropic-ai', 'claude-agent-sdk'].join('/'));

export function createClaudeSdkRunner(config, load = loadSdk) {
  return async ({ tools, ctx, system, history = [], userText, maxSteps = MAX_STEPS, onStep }) => {
    if (!config.claudeSdk.token) throw new LlmUnavailableError('Claude Agent SDK engine needs OPENROUTER_API_KEY or CLAUDE_SDK_TOKEN');
    const { query, createSdkMcpServer, tool } = await load();
    const used = [];
    const sources = new Set();
    let approvalId = null;

    const server = createSdkMcpServer({
      name: SERVER,
      version: '1.0.0',
      tools: tools.definitions.map(({ function: { name, description } }) =>
        tool(name, description, SHAPES[name], async (args) => {
          onStep?.(name);
          const result = await tools.run(name, args, ctx);
          used.push({ name, args });
          for (const hit of result.results ?? []) sources.add(hit.source);
          approvalId = result.approval_id ?? approvalId;
          return { content: [{ type: 'text', text: JSON.stringify(result) }] };
        })
      )
    });

    let last;
    try {
      for await (const message of query({
        prompt: transcript(history, userText),
        options: {
          systemPrompt: system,
          model: config.claudeSdk.model,
          maxTurns: maxSteps,
          mcpServers: { [SERVER]: server },
          // No built-in tools: this agent must never read files or run commands.
          tools: [],
          allowedTools: tools.definitions.map((d) => `mcp__${SERVER}__${d.function.name}`),
          permissionMode: 'dontAsk',
          settingSources: [],
          strictMcpConfig: true,
          persistSession: false,
          env: sdkEnvironment(config)
        }
      })) {
        if (message.type === 'result') last = message;
      }
    } catch (error) {
      // After a result the SDK may still throw; the result already says what happened.
      if (!last) throw new LlmUnavailableError(`Claude Agent SDK: ${error.message}`);
    }

    const gaveUp = last?.subtype === 'error_max_turns';
    if (!gaveUp && (last?.subtype !== 'success' || last.is_error || !last.result)) {
      if (last?.subtype === 'error_max_budget_usd') throw new BudgetError('Agent budget reached');
      throw new LlmUnavailableError(`Claude Agent SDK: ${last?.result || last?.subtype || 'no result'}`);
    }
    const usage = last.usage ?? {};
    return {
      answer: gaveUp ? GIVE_UP : last.result,
      used,
      sources: [...sources],
      steps: last.num_turns ?? used.length + 1,
      tokens: (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0),
      // The SDK prices every model as if it were Claude, which is wrong for a gateway model.
      cost: 0,
      provider: 'claude-agent-sdk',
      model: config.claudeSdk.model,
      approvalId
    };
  };
}
