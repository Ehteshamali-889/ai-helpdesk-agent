// Started by an MCP client. It talks over stdin/stdout, so nothing else may print to stdout.
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { loadConfig, requireDatabases } from './config.js';
import { createServices, ingestDocuments } from './bootstrap.js';
import { createMcpServer } from './mcp-server.js';

const config = requireDatabases(loadConfig());
const { tools, rag } = await createServices(config);
if (!config.qdrantUrl) await ingestDocuments(rag);
serveStdio(() => createMcpServer(tools, { shop: process.env.MCP_SHOP || 'shop-a', customerId: process.env.MCP_CUSTOMER || 'ali' }));
