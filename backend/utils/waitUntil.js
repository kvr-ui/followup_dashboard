// Wait for a condition another job in this process will make true. The check and
// whatever the caller does next run without a gap, so it is safe to take a flag:
//
//   await waitUntil(() => !running);
//   running = true;
async function waitUntil(ready, { timeoutMs = 2 * 60 * 1000, everyMs = 100 } = {}) {
  const until = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() >= until) throw new Error('Another sync of the same data is still running');
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

module.exports = { waitUntil };
