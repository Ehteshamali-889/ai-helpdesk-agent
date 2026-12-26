// Vercel entry point: vercel.json sends every request here.
import { createWebApp } from '../src/bootstrap.js';
import { loadConfig, requireDatabases, requireSignIn } from '../src/config.js';
import { serverless } from '../src/serverless.js';

export default serverless(() =>
  createWebApp(requireSignIn(requireDatabases(loadConfig({ ...process.env, NODE_ENV: 'production' }))))
);
