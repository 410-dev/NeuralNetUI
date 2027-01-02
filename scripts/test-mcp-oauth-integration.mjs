// MCP OAuth with automatic discovery and client registration, end to end through NeuralNetUI's routes: a mock MCP
// server that answers 401 with resource metadata, a mock authorization server with dynamic registration, PKCE and
// refresh tokens. Needs a production build (npm run build).
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { done, listen, startApp } from './lib/app.mjs';

const clients = new Map(), codes = new Map(), tokens = new Set(), refreshes = new Set();
const log = [];
let base = '';
const json = (res, status, value, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(value)); };
const mock = http.createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const url = new URL(req.url, base); log.push(`${req.method} ${url.pathname}`);
  if (url.pathname === '/.well-known/oauth-protected-resource/mcp') return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ['journal'] });
  if (url.pathname === '/.well-known/oauth-authorization-server') return json(res, 200, { issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register`, token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'], code_challenge_methods_supported: ['S256'] });
  if (url.pathname === '/oauth/register') { const meta = JSON.parse(raw); const id = `jc_${randomBytes(6).toString('hex')}`; clients.set(id, meta); return json(res, 201, { client_id: id, redirect_uris: meta.redirect_uris, token_endpoint_auth_method: meta.token_endpoint_auth_method }); }
  if (url.pathname === '/oauth/authorize') {
    const client = clients.get(url.searchParams.get('client_id'));
    assert.ok(client, 'registered client'); assert.ok(client.redirect_uris.includes(url.searchParams.get('redirect_uri')), 'registered redirect');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256'); assert.equal(url.searchParams.get('resource'), `${base}/mcp`); assert.equal(url.searchParams.get('scope'), 'journal');
    const code = randomBytes(8).toString('hex'); codes.set(code, { challenge: url.searchParams.get('code_challenge'), client: url.searchParams.get('client_id'), redirect: url.searchParams.get('redirect_uri') });
    const back = new URL(url.searchParams.get('redirect_uri')); back.searchParams.set('code', code); back.searchParams.set('state', url.searchParams.get('state'));
    res.writeHead(302, { Location: back.href }); return res.end();
  }
  if (url.pathname === '/oauth/token') {
    const form = new URLSearchParams(raw);
    const issue = () => { const access = `jo_${randomBytes(6).toString('hex')}`, refresh = `jr_${randomBytes(6).toString('hex')}`; tokens.add(access); refreshes.add(refresh); return json(res, 200, { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: 3600 }); };
    if (form.get('grant_type') === 'authorization_code') {
      const entry = codes.get(form.get('code')); codes.delete(form.get('code'));
      if (!entry || entry.client !== form.get('client_id') || entry.redirect !== form.get('redirect_uri') || createHash('sha256').update(form.get('code_verifier') || '').digest('base64url') !== entry.challenge) return json(res, 400, { error: 'invalid_grant' });
      assert.equal(form.get('resource'), `${base}/mcp`);
      return issue();
    }
    if (form.get('grant_type') === 'refresh_token') { if (!refreshes.delete(form.get('refresh_token'))) return json(res, 400, { error: 'invalid_grant' }); log.push('refreshed'); return issue(); }
    return json(res, 400, { error: 'unsupported_grant_type' });
  }
  if (url.pathname === '/mcp') {
    const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!tokens.has(bearer)) return json(res, 401, { error: 'invalid_token' }, { 'WWW-Authenticate': `Bearer error="invalid_token", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="journal"` });
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    const message = JSON.parse(raw);
    if (message.id === undefined) { res.writeHead(202); return res.end(); }
    if (message.method === 'initialize') return json(res, 200, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mock-journal', version: '1.0.0' } } });
    if (message.method === 'tools/list') return json(res, 200, { jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'write_entry', description: 'Write a diary entry', inputSchema: { type: 'object', properties: {} } }, { name: 'list_entries', description: 'List entries', inputSchema: { type: 'object', properties: {} } }] } });
    return json(res, 200, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'no' } });
  }
  json(res, 404, {});
});
base = `http://127.0.0.1:${await listen(mock)}`;

const app = await startApp({ language: 'ko' }), { root, json: call } = app;
await app.plan({ mcpEnabled: true, maxMcpConnections: 5 });
// Only the URL: no client id, secret or token.
const { connection } = await call('/api/mcp-connections', 'POST', { name: 'Journal', url: `${base}/mcp`, authType: 'oauth', oauth: { mode: 'auto' } });
assert.equal(connection.oauth.mode, 'auto'); assert.equal(connection.oauth.signedIn, false); assert.equal(connection.oauth.registered, false);
const start = await app.request(`/api/mcp-connections/${connection.id}/oauth`, 'POST', undefined, { headers: { Origin: root } }); assert.equal(start.status, 200);
const started = await start.json(), browser = start.headers.get('set-cookie'); assert.match(browser, /HttpOnly; SameSite=Lax/);
assert.equal(started.redirectUri, `${root}/api/mcp-connections/oauth/callback`);
assert.equal(clients.size, 1); const registered = [...clients.values()][0];
assert.equal(registered.token_endpoint_auth_method, 'none'); assert.equal(registered.client_name, 'NeuralNetUI');
const authorize = await fetch(started.url, { redirect: 'manual' }); assert.equal(authorize.status, 302);
// Somebody else who was sent the address cannot finish it; the browser that started it can.
const stranger = await fetch(authorize.headers.get('location')); assert.equal(stranger.status, 400); assert.match(await stranger.text(), /시작한 브라우저/);
const callback = await fetch(authorize.headers.get('location'), { headers: { cookie: browser.split(';')[0] } }); const page = await callback.text();
assert.equal(callback.status, 200, page); assert.match(page, /MCP 로그인 완료/);
const listed = (await call('/api/mcp-connections')).connections.find(item => item.id === connection.id);
assert.equal(listed.oauth.signedIn, true); assert.equal(listed.oauth.canRefresh, true); assert.equal(listed.oauth.issuer, base); assert.equal(listed.oauth.clientId, '', 'the registered client id is not shown');
const tools = await call(`/api/mcp-connections/${connection.id}/tools`);
assert.deepEqual(tools.tools.map(tool => tool.name), ['write_entry', 'list_entries']);
// An expired access token is renewed with the refresh token.
app.sql(db => { const row = db.prepare('SELECT oauth FROM mcp_connections WHERE id = ?').get(connection.id); db.prepare('UPDATE mcp_connections SET oauth = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row.oauth), expiresAt: Date.now() - 1000 }), connection.id); });
await call(`/api/mcp-connections/${connection.id}/tools`);
assert.ok(log.includes('refreshed'), 'refresh grant used');
// Saving the dialog again keeps the registration and the sign-in.
await call(`/api/mcp-connections/${connection.id}`, 'PUT', { name: 'Journal diary', url: `${base}/mcp`, authType: 'oauth', oauth: { mode: 'auto' } });
assert.equal((await call('/api/mcp-connections')).connections[0].oauth.signedIn, true);
// Switching to a pasted token drops the sign-in record.
await call(`/api/mcp-connections/${connection.id}`, 'PUT', { name: 'Journal diary', url: `${base}/mcp`, authType: 'oauth', credential: 'pasted-token' });
const pasted = (await call('/api/mcp-connections')).connections[0]; assert.equal(pasted.oauth, undefined); assert.equal(pasted.hasCredential, true);
done('MCP OAuth discovery from the 401, dynamic registration, PKCE sign-in through the callback, tools with the token, refresh, re-save, switch to pasted token');
