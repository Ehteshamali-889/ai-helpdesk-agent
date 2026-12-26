// The same tools, offered over MCP so any MCP client (Claude Code, Claude Desktop, Cursor) can use them.
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

const inputs = {
  search_policies: z.object({ query: z.string() }),
  get_order: z.object({ order_id: z.number().int() }),
  create_ticket: z.object({ subject: z.string() }),
  refund_order: z.object({ order_id: z.number().int(), reason: z.string() })
};

// ctx (shop and customer) is fixed when the server starts, so a client cannot switch identity.
export function createMcpServer(tools, ctx) {
  const server = new McpServer({ name: 'ai-helpdesk-agent', version: '1.0.0' });
  for (const { function: { name, description } } of tools.definitions) {
    server.registerTool(name, { description, inputSchema: inputs[name] }, async (args) => ({
      content: [{ type: 'text', text: JSON.stringify(await tools.run(name, args, ctx)) }]
    }));
  }
  return server;
}
