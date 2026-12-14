#!/usr/bin/env node
// Real Chromium checks against a running production build. No API interception,
// fake authentication, demo accounts, or mocked database responses.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium as playwright } from 'playwright-core';
import chromium, { inflate } from '@sparticuz/chromium';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

// The bundled Linux runtime also works outside AWS; use its own shared libs.
if (process.platform === 'linux' && !process.env.AWS_EXECUTION_ENV) {
  const packageDir = dirname(createRequire(import.meta.url).resolve('@sparticuz/chromium'));
  const libraries = await inflate(join(packageDir, '../bin/al2023.tar.br'));
  process.env.LD_LIBRARY_PATH = [join(libraries, 'lib'), join(tmpdir(), 'swiftshader'), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
}

const base = process.env.BROWSER_BASE_URL || 'http://127.0.0.1:3000';
const trustedOrigin = process.env.NEXT_PUBLIC_APP_URL || base;
const output = fileURLToPath(new URL('../artifacts/browser/', import.meta.url));
await mkdir(output, { recursive: true });
const windowsBrowser = process.platform === 'win32'
  ? [
      join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ].find(existsSync)
  : undefined;
if (process.platform === 'win32' && !windowsBrowser) {
  throw new Error('Browser smoke needs Google Chrome or Microsoft Edge installed on Windows.');
}
const browser = windowsBrowser
  ? await playwright.launch({ executablePath: windowsBrowser, args: ['--no-first-run', '--no-default-browser-check'], headless: true })
  : await playwright.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true });
const checks = [];
const errors = [];
let authBrowserConfigured = false;
try {
  const context = await browser.newContext({ deviceScaleFactor: 1 });
  const page = await context.newPage();
  let currentViewport = 'desktop';
  page.on('pageerror', (error) => errors.push({ viewport: currentViewport, message: error.message }));
  for (const viewport of [{ name: 'desktop', width: 1440, height: 1000 }, { name: 'mobile', width: 390, height: 844 }]) {
    currentViewport = viewport.name;
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(`${base}/login`, { waitUntil: 'networkidle' });
    const configured = await page.locator('#email').count() > 0;
    authBrowserConfigured = configured;
    if (configured) {
      await page.locator('#email').fill('browser-check@example.invalid');
      assert.equal(await page.locator('#email').inputValue(), 'browser-check@example.invalid');
      assert.equal(await page.locator('#password').isVisible(), true);
    } else {
      assert.match(await page.locator('body').innerText(), /AI service not configured/);
      assert.equal(await page.getByRole('button', { name: 'Retry' }).isVisible(), true);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'horizontal overflow');
    await page.screenshot({ path: join(output, `login-${viewport.name}.png`), fullPage: true });
    if (configured) {
      await page.getByRole('link', { name: /Create account/i }).click();
      await page.waitForURL('**/register');
      await page.locator('input[autocomplete="email"]').waitFor();
    } else {
      await page.goto(`${base}/register`, { waitUntil: 'networkidle' });
      assert.match(await page.locator('body').innerText(), /AI service not configured/);
    }
    checks.push(`${viewport.name}: ${configured ? "login inputs and registration navigation" : "honest unconfigured-auth state and retry control"}, responsive layout`);
  }

  // Real browser check for /offline route + offline toggle recovery
  currentViewport = 'offline';
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${base}/offline`, { waitUntil: 'networkidle' });
  assert.match(await page.locator('body').innerText(), /Cached conversations on this device/);
  await context.setOffline(true);
  await page.getByRole('button', { name: /Retry/i }).click();
  await page.waitForTimeout(350);
  assert.match(await page.locator('body').innerText(), /You're offline right now/);
  await context.setOffline(false);
  await page.getByRole('button', { name: /Retry/i }).click();
  await page.waitForTimeout(450);
  assert.match(await page.locator('body').innerText(), /You are back online/);
  checks.push('/offline: verified real offline state toggle and /api/ping recovery in browser');

  await context.close();
  for (const [path, status] of [['/api/models', 401], ['/api/devices', 401]]) {
    const response = await fetch(`${base}${path}`, { redirect: 'manual' });
    assert.equal(response.status, status, `${path} must reject unauthenticated requests`);
    checks.push(`${path}: real HTTP ${status}`);
  }
  const modelTestSameOrigin = await fetch(`${base}/api/models/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: trustedOrigin },
    body: JSON.stringify({ model_key: 'glm-4.7-flash' }),
  });
  assert.equal(modelTestSameOrigin.status, 401, 'Same-origin /api/models/test must require authentication');
  checks.push('/api/models/test (configured origin): real HTTP 401');

  const modelTestCrossOrigin = await fetch(`${base}/api/models/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.example' },
    body: JSON.stringify({ model_key: 'glm-4.7-flash' }),
  });
  assert.equal(modelTestCrossOrigin.status, 403, '/api/models/test must reject cross-origin CSRF');
  checks.push('/api/models/test (cross-origin): real HTTP 403');

  const liveToken = await fetch(`${base}/api/voice/live-token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: trustedOrigin },
    body: JSON.stringify({ language: 'bn-BD' }),
  });
  assert.equal(liveToken.status, 401);
  const liveCsrf = await fetch(`${base}/api/voice/live-token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.example' },
    body: JSON.stringify({ language: 'auto' }),
  });
  assert.equal(liveCsrf.status, 403);
  const liveWorklet = await fetch(`${base}/audio/live-capture.js`);
  assert.equal(liveWorklet.status, 200);
  assert.match(await liveWorklet.text(), /registerProcessor/);
  assert.match(liveWorklet.headers.get('permissions-policy'), /camera=\(self\)/);
  checks.push('/api/voice/live-token: real auth/CSRF 401/403; capture worklet HTTP 200; same-origin camera permission policy');

  const ping = await fetch(`${base}/api/ping`);
  assert.equal(ping.status, 200);
  const pingBody = await ping.json();
  assert.equal(pingBody.ok, true);
  assert.equal(pingBody.version, '1.2.0');
  checks.push(`/api/ping: HTTP 200 v${pingBody.version}`);

  const sw = await fetch(`${base}/sw.js`);
  assert.equal(sw.status, 200);
  const swText = await sw.text();
  assert.match(swText, /\/offline/);
  checks.push('/sw.js: HTTP 200 with offline cache shell');

  const appVer = await fetch(`${base}/api/app/version?platform=android&current_version=1.0.0&build=1`);
  assert.equal(appVer.status, 200);
  const appVerBody = await appVer.json();
  assert.equal(appVerBody.latest_version, '1.2.0');
  assert.equal(appVerBody.update_available, true);
  checks.push(`/api/app/version: HTTP 200 latest=v${appVerBody.latest_version}`);

  for (const protectedRoute of ['/notifications', '/mirror', '/admin/email']) {
    const r = await fetch(`${base}${protectedRoute}`, { redirect: 'manual' });
    assert.equal(r.status >= 300 && r.status < 400, true, `${protectedRoute} must redirect unauthenticated visitors`);
    checks.push(`${protectedRoute}: unauthenticated redirect HTTP ${r.status}`);
  }

  const rpcCrossOrigin = await fetch(`${base}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.example' },
    body: JSON.stringify({ action: 'admin_email_status' }),
  });
  assert.equal(rpcCrossOrigin.status, 403);
  checks.push('/api/rpc (cross-origin): real HTTP 403');

  const rpcUnauth = await fetch(`${base}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: trustedOrigin },
    body: JSON.stringify({ action: 'admin_email_status' }),
  });
  assert.equal(rpcUnauth.status, 401);
  checks.push('/api/rpc admin_email_status (unauthenticated): real HTTP 401');

  const csrf = await fetch(`${base}/api/auth/session`, { method: 'DELETE', headers: { Origin: 'https://attacker.example' } });
  assert.equal(csrf.status, 403);
  checks.push('cross-origin session deletion: real HTTP 403');
  const worker = await fetch(`${base}/api/jobs/automations`, { method: 'POST' });
  assert.equal(worker.status, 503);
  assert.equal((await worker.json()).error, 'WORKER_NOT_CONFIGURED');
  checks.push('unconfigured automation worker: explicit HTTP 503, not a fake success');
  const health = await fetch(`${base}/api/health`);
  const healthBody = await health.json();
  assert.equal(typeof healthBody.ok, 'boolean');
  checks.push(`health endpoint: HTTP ${health.status}, ok=${healthBody.ok}; local service credentials not supplied`);
  assert.deepEqual(errors, [], 'uncaught browser errors');
  await writeFile(join(output, 'results.json'), JSON.stringify({ checkedAt: new Date().toISOString(), base, authenticatedWorkflowsTested: false, authBrowserConfigured, checks, browserErrors: errors }, null, 2));
  console.log(checks.join('\n'));
} finally { await browser.close(); }
