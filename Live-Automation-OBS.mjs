import { chromium } from 'playwright';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const channelId = (process.env.LIVE_CHANNEL_ID || '').trim();
const managedChannelName = (process.env.LIVE_MANAGED_CHANNEL_NAME || '').trim();
let studioUrl = '';
const desiredGame = process.env.LIVE_GAME_TITLE || '';
const obsUrl = process.env.OBS_WEBSOCKET_URL || 'ws://127.0.0.1:4457';
const obsSettings = process.env.OBS_WEBSOCKET_SETTINGS || '';

async function getObsPassword() {
  if (obsSettings) {
    try {
      const local = JSON.parse((await readFile(obsSettings, 'utf8')).replace(/^\uFEFF/, ''));
      if (typeof local.server_password === 'string' && local.server_password) return local.server_password;
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not read the local OBS WebSocket settings.');
    }
  }
  return process.env.OBS_WEBSOCKET_PASSWORD || '';
}
const obsProfileName = process.env.OBS_PROFILE_NAME || 'Untitled';
const obsSceneCollection = process.env.OBS_SCENE_COLLECTION || 'Untitled';
const studioLoadSeconds = Number(process.env.STUDIO_LOAD_SECONDS || '30');
const afterGameSeconds = Number(process.env.AFTER_GAME_SECONDS || '15');
const beforeStreamSeconds = Number(process.env.BEFORE_STREAM_SECONDS || '10');
// A dedicated controller profile preserves its own sign-in after the first
// login, without accessing the user's regular Edge profile.
const browserProfile = process.env.LIVE_BROWSER_PROFILE;
const edgePath = process.env.LIVE_BROWSER_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const logsDirectory = process.env.LIVE_LOGS_DIRECTORY;
const activityLogPath = join(logsDirectory, 'Live-Automation-OBS.log');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date().toLocaleString();
async function activity(message) {
  const entry = `[${now()}] ${message}`;
  console.log(entry);
  await mkdir(logsDirectory, { recursive: true }).catch(() => {});
  await appendFile(activityLogPath, `${entry}\n`).catch(() => {});
}

async function countdown(seconds, label) {
  for (let remaining = seconds; remaining > 0; remaining -= 1) {
    // Keep the timer in one command-window line instead of adding a new line
    // for every second.
    process.stdout.write(`\r[${now()}] ${label}: ${remaining} seconds remaining   `);
    await sleep(1000);
  }
  process.stdout.write('\n');
}

function resolveStudioUrl() {
  if (!/^UC[\w-]{22}$/.test(channelId) || !managedChannelName) {
    throw new Error('The fixed channel ID or managed channel name is invalid. OBS was not started.');
  }
  const target = `https://studio.youtube.com/channel/${channelId}/livestreaming`;
  console.log(`[${now()}] V6 FIXED-ID: opening ${managedChannelName} Go Live directly: ${target}`);
  return target;
}

async function studioPermissionDenied(page) {
  return await page.getByText(/you don't have permission to view this page/i).first().isVisible().catch(() => false);
}

async function isExpectedLivePage(page) {
  let url;
  try {
    url = new URL(page.url());
  } catch {
    return false;
  }
  if (url.origin !== 'https://studio.youtube.com' || !/\/livestreaming\/?$/i.test(url.pathname)) return false;
  if (url.pathname.includes(`/channel/${channelId}/livestreaming`)) return true;
  // After the saved game is displayed, Studio can replace /channel/ID with
  // /video/BROADCAST_ID. This is still the same live page opened from the
  // verified fixed channel, not the generic dashboard.
  if (/^\/video\/[^/]+\/livestreaming\/?$/i.test(url.pathname)) {
    if (!await visibleSavedGameIsCorrect(page)) return false;
    console.log(`[${now()}] V6: Studio moved to its broadcast live URL with ${desiredGame} still visible: ${page.url()}`);
    return true;
  }
  if (!/^\/o\/[^/]+\/livestreaming\/?$/i.test(url.pathname)) return false;
  // Studio may replace its /channel/ID route with another live-page route
  // after the game Edit dialog closes. Accept that route only when the exact
  // managed channel name is visible; never accept the plain dashboard.
  const names = await page.getByText(managedChannelName, { exact: true }).all();
  for (const name of names) {
    if (await name.isVisible().catch(() => false)) {
      console.log(`[${now()}] V6: Studio changed the live URL, but ${managedChannelName} is visible on its livestream page: ${page.url()}`);
      return true;
    }
  }
  return false;
}

async function dismissEdgeRestorePopup() {
  // The previous Windows UI helper required PowerShell, which is broken on
  // this PC. Edge is launched with its restore bubble disabled; Escape is
  // also sent through Playwright where applicable.
}

function obsUnreachable(message) {
  return Object.assign(new Error(message), { code: 'OBS_UNREACHABLE' });
}

async function connectObs() {
  const ws = new WebSocket(obsUrl);
  const inbox = [];
  ws.addEventListener('message', (event) => {
    try { inbox.push(JSON.parse(event.data)); } catch {}
  });
  async function receive(op) {
    const deadline = Date.now() + 8000;
    for (;;) {
      const index = inbox.findIndex((message) => message.op === op);
      if (index >= 0) return inbox.splice(index, 1)[0];
      if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        throw new Error('OBS WebSocket closed before the handshake or request completed. Check its password and server settings.');
      }
      if (Date.now() >= deadline) throw new Error(`OBS WebSocket did not answer operation ${op} within 8 seconds.`);
      await sleep(50);
    }
  }
  let connectionTimer;
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', () => reject(obsUnreachable(`Could not connect to OBS WebSocket at ${obsUrl}.`)), { once: true });
      }),
      new Promise((_, reject) => {
        connectionTimer = setTimeout(() => reject(obsUnreachable(`Timed out connecting to OBS WebSocket at ${obsUrl}.`)), 8000);
      }),
    ]);
    const hello = await receive(0);
    if (hello.d?.authentication) {
      const obsPassword = await getObsPassword();
      if (!obsPassword) throw new Error(`OBS WebSocket authentication is ON. Enter its password locally in ${process.env.LIVE_CONFIG_FILE} as obsWebSocketPassword.`);
      const { salt, challenge } = hello.d.authentication;
      const secret = createHash('sha256').update(obsPassword + salt).digest('base64');
      const authentication = createHash('sha256').update(secret + challenge).digest('base64');
      ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, authentication } }));
    } else {
      ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1 } }));
    }
    await receive(2);
    return { ws, receive };
  } catch (error) {
    try { ws.close(); } catch {}
    throw error;
  } finally {
    clearTimeout(connectionTimer);
  }
}

async function ensureChannelObs(checkOnly) {
  try {
    await verifyChannelObs();
    return;
  } catch (error) {
    if (checkOnly || error.code !== 'OBS_UNREACHABLE') throw error;
  }

  await activity('Opening the OBS window for ' + managedChannelName + '.');
  const launcher = fileURLToPath(new URL('./Open-OBS.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [launcher], { windowsHide: true })
    .catch((error) => { throw new Error(error.stderr?.trim() || error.message); });
  if (stdout.trim()) await activity(stdout.trim());
  for (let attempt = 0; attempt < 15; attempt += 1) {
    await sleep(1000);
    try {
      await verifyChannelObs();
      return;
    } catch (error) {
      if (error.code !== 'OBS_UNREACHABLE') throw error;
    }
  }
  throw new Error('OBS did not answer at ' + obsUrl + '. In this OBS window, enable Tools > WebSocket Server Settings on the configured port, then run CHECK-OBS.cmd.');
}

async function closeObsApp() {
  // Do not force-close OBS (or call PowerShell) after a controller error.
  // Leave the app visible so the user can inspect its state safely.
  console.log(`[${now()}] Controller stopped; OBS was left open for inspection.`);
}

async function obsRequest(type, requestData = {}) {
  const { ws, receive } = await connectObs();
  try {
    const requestId = crypto.randomUUID();
    ws.send(JSON.stringify({ op: 6, d: { requestType: type, requestId, requestData } }));
    for (;;) {
      const reply = await receive(7);
      if (reply.d.requestId !== requestId) continue;
      if (!reply.d.requestStatus.result) throw new Error(`${type} was rejected by OBS.`);
      return reply.d.responseData || {};
    }
  } finally {
    ws.close();
  }
}

async function verifyChannelObs() {
  const profile = await obsRequest('GetProfileList');
  const collection = await obsRequest('GetSceneCollectionList');
  if (profile.currentProfileName !== obsProfileName || collection.currentSceneCollectionName !== obsSceneCollection) {
    throw new Error(`Wrong OBS at ${obsUrl}. Expected profile "${obsProfileName}" and collection "${obsSceneCollection}"; OBS currently has profile "${profile.currentProfileName}" and collection "${collection.currentSceneCollectionName}". Select the expected profile and collection in OBS. No stream was started.`);
  }
  const scenes = await obsRequest('GetSceneList');
  const activeScene = scenes.currentProgramSceneName;
  if (!activeScene) throw new Error(`${managedChannelName} OBS has no active scene. Add a capture source before starting automation.`);
  const items = await obsRequest('GetSceneItemList', { sceneName: activeScene });
  if (!items.sceneItems?.some((item) => item.sceneItemEnabled)) {
    throw new Error(`${managedChannelName} OBS scene "${activeScene}" has no enabled source. Add and test a capture source before starting automation.`);
  }
}

async function recoverStudioError(page) {
  // YouTube Studio sometimes displays "Something went wrong" with a
  // "Try again" button. Recover from that page before touching Edit so the
  // rest of the title flow never runs on a failed Studio screen.
  const errorHeading = page.getByText(/^Something went wrong$/i).first();
  const errorDetail = page.getByText(/Oops, something went wrong\.?/i).first();
  const hasError = await errorHeading.isVisible().catch(() => false)
    || await errorDetail.isVisible().catch(() => false);
  if (!hasError) return false;

  const retry = page.getByRole('button', { name: /Try again/i }).first();
  if (!await retry.isVisible().catch(() => false)) {
    throw new Error('Studio showed “Something went wrong”, but its Try again button is not ready yet.');
  }
  console.log(`[${now()}] Studio showed an error. Selecting Try again.`);
  await retry.click();
  await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
  await sleep(2500);
  return true;
}

async function dualStreamToggleState(toggle) {
  return await toggle.evaluate((element) => {
    const ariaChecked = element.getAttribute('aria-checked');
    if (ariaChecked === 'true') return true;
    if (ariaChecked === 'false') return false;
    const ariaPressed = element.getAttribute('aria-pressed');
    if (ariaPressed === 'true') return true;
    if (ariaPressed === 'false') return false;
    if ('checked' in element) return Boolean(element.checked);
    if (element.hasAttribute('checked')) return true;
    const classes = String(element.className || '');
    if (/\bchecked\b|\bselected\b|\bactive\b/i.test(classes)) return true;
    return null;
  });
}

async function findDualStreamToggle(page) {
  const directCandidates = [
    page.getByRole('switch', { name: /dual stream/i }),
    page.getByRole('checkbox', { name: /dual stream/i }),
    page.locator('[aria-label*="Dual stream" i][role="switch"]'),
  ];
  for (const candidate of directCandidates) {
    for (const item of await candidate.all()) {
      if (await item.isVisible().catch(() => false)) return item;
    }
  }

  const labels = await page.getByText(/^Dual stream$/i).all();
  for (const label of labels) {
    if (!await label.isVisible().catch(() => false)) continue;
    let container = label;
    for (let level = 0; level < 6; level += 1) {
      container = container.locator('xpath=..');
      const toggles = container.locator('tp-yt-paper-toggle-button, [role="switch"], input[type="checkbox"], button[aria-pressed]');
      for (const toggle of await toggles.all()) {
        if (await toggle.isVisible().catch(() => false)) return toggle;
      }
    }
  }
  return null;
}

async function ensureDualStreamOff(page) {
  await page.bringToFront();
  const labelVisible = await page.getByText(/^Dual stream$/i).first().isVisible().catch(() => false);
  const toggle = await findDualStreamToggle(page);
  if (!toggle) {
    if (labelVisible) {
      throw new Error('Dual stream is visible, but its switch could not be identified. OBS will not start.');
    }
    await activity('Dual stream option is not displayed for this live; continuing with the normal single stream.');
    return;
  }

  const state = await dualStreamToggleState(toggle);
  if (state === false) {
    await activity('Dual stream verified OFF before this live.');
    return;
  }
  if (state !== true) {
    throw new Error('Dual stream switch state could not be verified. OBS will not start.');
  }

  await toggle.click();
  await sleep(1200);
  const updatedToggle = await findDualStreamToggle(page);
  const updatedState = updatedToggle ? await dualStreamToggleState(updatedToggle) : null;
  if (updatedState !== false) {
    throw new Error('Dual stream could not be confirmed OFF after clicking its switch. OBS will not start.');
  }
  await activity('Dual stream was ON and has been turned OFF for this live.');
}

async function visibleSavedGameIsCorrect(page) {
  // YouTube's dashboard summary is sufficient when it visibly shows the
  // exact saved game. This avoids depending on the Edit button, which Studio
  // sometimes renders late or without the accessible name "Edit".
  const matches = await page.getByText(desiredGame, { exact: true }).all();
  for (const match of matches) {
    if (await match.isVisible().catch(() => false)) return true;
  }
  return false;
}

async function clickVisibleEditButton(page) {
  const candidates = [
    page.getByRole('button', { name: /^Edit$/i }),
    page.locator('button[aria-label*="Edit" i]'),
    page.locator('ytcp-button').filter({ hasText: /^Edit$/i }),
  ];
  for (const candidate of candidates) {
    const items = await candidate.all();
    for (const item of items) {
      if (!await item.isVisible().catch(() => false)) continue;
      await item.click({ timeout: 10000 });
      return true;
    }
  }
  return false;
}

function studioEditDialog(page) {
  return page.getByRole('dialog', { name: 'Edit settings' }).filter({ visible: true }).last();
}

async function cancelStudioEdit(dialog) {
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  // Focusing the button takes focus out of the game picker before activation.
  await cancel.focus({ timeout: 8000 });
  await cancel.press('Enter', { timeout: 8000 });
  await dialog.waitFor({ state: 'hidden', timeout: 8000 });
}

async function openSavedStudioEdit(page) {
  const dialog = studioEditDialog(page);
  if (await dialog.isVisible()) await cancelStudioEdit(dialog);
  if (!await clickVisibleEditButton(page)) throw new Error('Studio Edit settings could not be opened.');
  await dialog.waitFor({ state: 'visible', timeout: 15000 });
  return dialog;
}

async function savedGameField(dialog) {
  const field = dialog.getByRole('textbox', { name: 'Game title (optional)', exact: true });
  await field.waitFor({ state: 'visible', timeout: 8000 });
  return field;
}

function sameGame(text) {
  return text.trim().toLowerCase() === desiredGame.toLowerCase();
}

async function setAndConfirmGame(page) {
  await recoverStudioError(page);
  const dialog = await openSavedStudioEdit(page);
  const game = await savedGameField(dialog);
  const gameMatches = sameGame(await game.inputValue());
  if (gameMatches) {
    await cancelStudioEdit(dialog);
    return;
  }
  await selectGame(page, game);
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await save.focus({ timeout: 8000 });
  await save.click({ timeout: 10000 });
  await dialog.waitFor({ state: 'hidden', timeout: 15000 });
  await sleep(1500);
  await verifySavedGameBeforeStream(page);
}

async function selectGame(page, game) {

  const menu = page.locator('ytcp-text-menu#search-results');
  const result = menu.getByText(desiredGame, { exact: true }).filter({ visible: true }).first();
  const searchTerms = [...new Set([desiredGame, desiredGame.split(' ').slice(0, -1).join(' ')])].filter(Boolean);
  for (const term of searchTerms) {
    await game.click();
    await game.fill('');
    await game.pressSequentially(term, { delay: 40 });
    await result.waitFor({ state: 'visible', timeout: 6500 }).catch(() => {});
    if (await result.isVisible()) break;
  }
  if (!await result.isVisible()) {
    const suggestions = await menu.locator('.right-container:visible').allTextContents();
    const detail = suggestions.map((text) => text.trim().replace(/\s+/g, ' ')).join(' | ').slice(0, 240);
    throw new Error('YouTube did not offer an exact picker result for ' + desiredGame + (detail ? '. Visible suggestions: ' + detail : '.'));
  }
  await result.click({ timeout: 8000 });
  if (!sameGame(await game.inputValue())) throw new Error('The exact game result did not populate the Game title field.');
}

async function waitForSavedGame(page) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await setAndConfirmGame(page);
      await activity('Saved game verified in Studio Edit settings: ' + desiredGame);
      return;
    } catch (error) {
      await activity('Game title check ' + attempt + '/3 failed: ' + error.message);
      if (attempt === 3 || page.isClosed()) throw error;
      await sleep(2000);
    }
  }
}

async function verifySavedGameBeforeStream(page) {
  const dialog = await openSavedStudioEdit(page);
  const gameMatches = sameGame(await (await savedGameField(dialog)).inputValue());
  await cancelStudioEdit(dialog);
  if (!gameMatches) throw new Error('Studio has not saved the requested game: ' + desiredGame + '.');
}

async function confirmObsStopped() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const output = await obsRequest('GetStreamStatus');
    if (!output.outputActive && !output.outputReconnecting) return;
    await sleep(1000);
  }
  throw new Error('OBS did not confirm the output stopped. Check OBS before restarting.');
}

async function studioShowsLive(page) {
  const end = page.getByRole('button', { name: /^End stream$/i }).filter({ visible: true }).last();
  return await end.isVisible() && await end.isEnabled();
}

async function waitForLiveConfirmation(page) {
  const deadline = performance.now() + 120000;
  let obsActive = false;
  while (performance.now() < deadline) {
    const status = await obsRequest('GetStreamStatus');
    if (status.outputActive && !status.outputReconnecting) {
      if (!obsActive) {
        obsActive = true;
        await activity('OBS output active. Waiting for YouTube Studio to confirm the live.');
      }
      if (await studioShowsLive(page)) {
        await activity('YouTube Studio confirmed that the stream is live.');
        return;
      }
    } else if (obsActive && !status.outputActive && !status.outputReconnecting) {
      throw new Error('OBS stopped sending video before YouTube confirmed the live.');
    }
    await sleep(3000);
  }
  throw new Error('YouTube did not confirm the live within two minutes. Check the stream key and YouTube Studio auto-start setting.');
}

if (process.env.SAFE_CHECK !== '1' || process.env.CHECK_OBS_ONLY === '1') {
  try {
    await ensureChannelObs(process.env.CHECK_OBS_ONLY === '1');
  } catch (error) {
    console.error(`Open ${managedChannelName} OBS with OPEN-OBS.cmd and verify its setup at ${obsUrl}.`);
    throw error;
  }
  if (process.env.CHECK_OBS_ONLY === '1') {
    console.log(`${managedChannelName} OBS verified at ${obsUrl} with an enabled scene source.`);
    process.exit(0);
  }
}

console.log('Opening YouTube Studio controller. Do not close the Edge window.');
console.log(`The stream will start only after Game: ${desiredGame} is visible.`);
let context;
try {
  context = await chromium.launchPersistentContext(browserProfile, {
    executablePath: edgePath,
    headless: false,
    viewport: null,
    args: ['--start-maximized', '--disable-session-crashed-bubble'],
  });
} catch (error) {
  if (/opening in existing browser session|profile.{0,40}in use|processsingleton/i.test(error.message)) {
    throw new Error('The dedicated Edge profile is already open. Close the entire Edge window opened by LOGIN-FIRST.cmd, then run START-LIVE-AUTOMATION.cmd again.');
  }
  throw new Error('Edge could not open the dedicated automation profile. ' + error.message.split('\n')[0]);
}
const openedPages = context.pages();
// A restored Edge session may contain several tabs and put about:blank first.
// Prefer an existing Studio tab; otherwise reuse a blank tab or create one.
let page = openedPages.find((candidate) => /^https:\/\/studio\.youtube\.com\//i.test(candidate.url()))
  ?? openedPages.find((candidate) => candidate.url() === 'about:blank')
  ?? await context.newPage();
await page.bringToFront();

// Edge can still show a session-recovery bubble at the right side after a
// forced close. Escape dismisses that bubble before Studio is opened.
await page.keyboard.press('Escape').catch(() => {});
await dismissEdgeRestorePopup();

// Do not inspect Game title immediately. Studio needs 30 seconds to fully show
// the Go Live dashboard and its saved details before any check is attempted.
let initialStudioLoaded = false;
console.log('Opening Go Live in YouTube Studio, then waiting 30 seconds before checking the game title.');
for (let attempt = 1; attempt <= 4 && !initialStudioLoaded; attempt += 1) {
  try {
    studioUrl = await resolveStudioUrl(page);
    await page.goto(studioUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    if (!/^https:\/\/studio\.youtube\.com\//i.test(page.url())) {
      throw new Error(`Navigation remained on ${page.url()}.`);
    }
    if (!page.url().includes(`/channel/${channelId}/livestreaming`)) {
      throw new Error(`Go Live did not open for ${managedChannelName}; current page: ${page.url()}. No live will start.`);
    }
    if (await studioPermissionDenied(page)) {
      throw new Error(`The signed-in Edge account cannot view ${managedChannelName} in YouTube Studio. Run ${process.env.LIVE_LOGIN_COMMAND} and select the manager account.`);
    }
    await page.bringToFront();
    await dismissEdgeRestorePopup();
    initialStudioLoaded = true;
  } catch (error) {
    await activity(`Studio loading attempt ${attempt}/4 failed: ${error.message}`);
    if (attempt < 4) {
      const studioPage = context.pages().find((candidate) => /^https:\/\/studio\.youtube\.com\//i.test(candidate.url()));
      page = studioPage ?? await context.newPage();
      await page.bringToFront().catch(() => {});
      await sleep(3000);
    }
  }
}
if (!initialStudioLoaded) {
  console.error('STOPPED: YouTube Studio could not be loaded after 4 attempts. Close all dedicated Edge windows, confirm the internet connection, and run START again.');
  await context.close().catch(() => {});
  process.exit(1);
}
await countdown(studioLoadSeconds, 'Studio loading');

// Internal safe check: verifies that Edge can be launched without touching
// YouTube settings, OBS, or a live stream.
if (process.env.SAFE_CHECK === '1') {
  console.log('SAFE_CHECK_OK: Edge opened successfully. No live was started.');
  await context.close();
  process.exit(0);
}

let obsStreamStarted = false;
try {
  if (process.env.CHECK_STUDIO_ONLY === '1') {
    await waitForSavedGame(page);
    await verifySavedGameBeforeStream(page);
    await activity('Studio title check passed. No OBS stream was started.');
    await context.close();
    process.exit(0);
  }
  await waitForSavedGame(page);
  if (!await isExpectedLivePage(page)) {
    throw new Error(`Studio is not on a verified ${managedChannelName} livestream page; refusing to start OBS. Current page: ${page.url()}`);
  }
  if (await studioPermissionDenied(page)) {
    throw new Error(`Studio permission was denied for ${managedChannelName}; refusing to start OBS.`);
  }
  await ensureDualStreamOff(page);
  await countdown(afterGameSeconds, 'Game title confirmed; OBS starts');

  await countdown(beforeStreamSeconds, 'OBS ready; stream starts');
  await verifySavedGameBeforeStream(page);
  await verifyChannelObs();
  const output = await obsRequest('GetStreamStatus');
  if (output.outputActive || output.outputReconnecting) throw new Error('OBS is already streaming. Stop the existing output before starting automation.');
  const { streamServiceSettings } = await obsRequest('GetStreamServiceSettings');
  if (!streamServiceSettings?.key?.trim()) throw new Error('The OBS stream key is missing. Add it under OBS Settings > Stream.');
  await activity('Saved game and OBS settings verified. Starting OBS stream.');
  await obsRequest('StartStream');
  obsStreamStarted = true;
  await waitForLiveConfirmation(page);
  obsStreamStarted = false; // Startup complete. The operator now owns the stream.
  console.log('Live. End the stream manually in YouTube Studio and stop OBS when ready.');
  console.log('Closing Edge or this window will not stop your stream.');
  if (context.pages().length) await new Promise(resolve => context.once('close', resolve));
} catch (error) {
  await activity(`STOPPED: ${error.message}`);
  console.log('The controller did not start or restart a live after this error.');
  if (obsStreamStarted) {
    console.log('Stopping OBS stream after the controller error.');
    await (async () => {
      const output = await obsRequest('GetStreamStatus');
      if (output.outputActive || output.outputReconnecting) await obsRequest('StopStream');
      await confirmObsStopped();
      obsStreamStarted = false;
    })().catch((stopError) => {
      console.error(`URGENT: OBS may still be streaming. Stop it manually. ${stopError.message}`);
    });
  }
  if (/Edge browser closed|Target page, context or browser has been closed/i.test(error.message)) {
    await closeObsApp().catch(() => {});
  }
  await context.close().catch(() => {});
  process.exitCode = 1;
}
