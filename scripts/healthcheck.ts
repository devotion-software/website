// Docker HEALTHCHECK: asks the running server's /health. The slim Bun image has no curl or wget, so Bun does it.
export {}; // a module, so top-level await type-checks

const port = process.env.PORT || '3000';
try {
  const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(4000) });
  process.exit(res.ok ? 0 : 1);
} catch {
  process.exit(1);
}
