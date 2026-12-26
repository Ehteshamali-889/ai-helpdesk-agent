// For hosts that call a function per request (Vercel) in place of a server that listens.
// The app is built once per instance and reused; a failed start is tried again on the next request.
export function serverless(load, log = console) {
  let ready;
  return async (req, res) => {
    let app;
    try {
      ready ??= load();
      ({ app } = await ready);
    } catch (error) {
      ready = undefined;
      log.error(`Start-up failed: ${error.message}`);
      res.statusCode = 503;
      res.end('The service could not start. Please try again shortly.');
      return;
    }
    app(req, res);
  };
}
