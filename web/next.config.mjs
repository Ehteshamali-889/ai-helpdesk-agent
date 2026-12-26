// Production: plain static files that Express serves (one container, one URL).
// Development: "next dev" on port 3001 forwards API calls to Express on port 3000.
const dev = process.env.NODE_ENV === 'development';

export default dev
  ? { rewrites: async () => [{ source: '/api/:path*', destination: 'http://localhost:3000/api/:path*' }] }
  : { output: 'export', trailingSlash: true };
