// For the integration scripts: node --import ./scripts/with-setup-code.mjs scripts/test-<name>-integration.mjs
// The server they start creates its first account only with a setup code (lib/setup-code.ts). This presets one for the
// server and sends it along, so that no script has to read the server's log.
process.env.NEURAL_CHAT_SETUP_CODE ||= "INTEGRATION-TESTS";
const send = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (!String(input?.url ?? input).endsWith("/api/auth/setup") || typeof init?.body !== "string") return send(input, init);
  return send(input, { ...init, body: JSON.stringify({ setupCode: process.env.NEURAL_CHAT_SETUP_CODE, ...JSON.parse(init.body) }) });
};
