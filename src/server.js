import { loadConfig, requireDatabases, requireSignIn } from './config.js';
import { startServer } from './bootstrap.js';

const app = await startServer(requireSignIn(requireDatabases(loadConfig())));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.stop().then(() => process.exit(0)));
