import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { chromium } from '@playwright/test';

const exe = resolve(process.argv[2] ?? 'TideCueStudio.exe');
const userData = await mkdtemp(join(tmpdir(), '潮汐 解压验收 '));
const artifacts = resolve('test-results');
await mkdir(artifacts, {recursive: true});

async function findPort() {
  const server = createServer();
  await new Promise(resolvePort => server.listen(0, '127.0.0.1', resolvePort));
  const value = server.address().port;
  await new Promise(resolveClose => server.close(resolveClose));
  return value;
}

const inspection = await findPort();
const port = await findPort();
const system = process.env.SystemRoot;
const child = spawn(exe, [], {windowsHide: true, stdio: 'ignore', env: {...process.env,
  Path: `${system}\\System32;${system}`, PYTHONHOME: '', PYTHONPATH: '', TIDECUE_HOME: userData,
  WEBVIEW2_USER_DATA_FOLDER: join(userData, 'webview'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${inspection} --disable-background-networking --no-first-run`,
}});

async function DevTools() {
  for (let attempt = 0; attempt < 90; attempt++) {
    assert.equal(child.exitCode, null, 'TideCue exited during startup');
    try {
      const response = await fetch(`http://127.0.0.1:${inspection}/json/list`, {signal: AbortSignal.timeout(250)});
      if (response.ok && (await response.json()).length) return chromium.connectOverCDP(`http://127.0.0.1:${inspection}`, {timeout: 5000});
    } catch {};
    await new Promise(done => setTimeout(done, 150));
  }
  throw new Error('No WebView2 target; verify runtime and run in interactive Windows session');
}

let browser;
try {
  browser = await DevTools();
  const context = browser.contexts()[0];
  await context.route(/^https?:/, route => {
    const domain = new URL(route.request().url()).hostname;
    return ['127.0.0.1','tauri.localhost','ipc.localhost'].includes(domain) ? route.continue() : route.abort();
  });
  const page = browser.contexts().flatMap(folder => folder.pages())[0] ?? await context.waitForEvent('page', {timeout: 15000});
  console.log(`Attached WebView2: ${page.url()}`);
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  await page.getByRole('heading', {name:'工作台.'}).waitFor({timeout: 20000});
  await page.getByRole('button', {name:'体验试播'}).click();
  await page.getByText('离线试播 · 不进入直播').waitFor();
  await page.waitForFunction(() => {
    const element = document.querySelector('.actor-mouth');
    return element && element.style.transform !== 'scaleY(0.34)';
  });
  await page.screenshot({path: join(artifacts, 'desktop-workbench.png')});
  await page.getByText('试播完成 · 你听到了测试音吗？').waitFor({timeout:8000});
  const result = await page.evaluate(async ({stagePort}) => {
    const invoke = (op, payload = {}) => window.__TAURI_INTERNALS__.invoke('studio', {op, payload});
    let snapshot = await invoke('snapshot');
    snapshot.config.chat_type = 'reread';
    snapshot.config.live2d.port = stagePort;
    snapshot.config.web_captions_printer.enable = false;
    return invoke('save_config', {revision:snapshot.revision, config:snapshot.config, secrets:[{path:['openai','api_key'], value:'test-only-not-a-credential'}]});
  }, {stagePort: port});
  assert.deepEqual(result.credentialPaths, [['openai', 'api_key']]);
  assert.doesNotMatch(await readFile(join(userData, 'profile.json'), 'utf8'), /test-only-not-a-credential/);
  await page.getByRole('navigation').getByRole('button', {name:'舞台编辑'}).click();
  await page.getByLabel('舞台标题').fill('潮汐验收舞台');
  await page.getByRole('button', {name:'保存画面'}).last().click();
  await page.getByText('舞台草稿已保存').waitFor();
  await page.getByRole('navigation').getByRole('button', {name:'工作台'}).click();
  await page.getByRole('button', {name:'准备直播'}).click();
  await page.getByRole('button', {name:'停止主播'}).waitFor({timeout: 25000});
  await page.frameLocator('iframe[title="真实本地舞台输出"]').getByText('潮汐验收舞台').waitFor({timeout:10000});
  assert.equal(await page.getByText('本次尚未收到').count(), 1);
  await page.getByRole('button', {name:'停止主播'}).click();
  await page.getByRole('dialog').getByRole('button', {name:'停止主播'}).click();
  await page.getByRole('button', {name:'准备直播'}).waitFor({timeout:12000});
  assert.equal(faults.length, 0, faults.join('\n'));
  console.log('Verified real packaged WebView2: offline rehearsal, moving mouth, DPAPI persistence, local engine start and stop, stage iframe');
} finally {
  if (browser) await browser.close().catch(() => undefined);
  child.kill();
}
