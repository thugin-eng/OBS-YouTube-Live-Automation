import { appendFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { folder, readChannelConfig } from './Channel-Config.mjs';

if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error('STOPPED: Node.js 22 or later is required. Current version: ' + process.version);
  process.exit(1);
}

const checkObsOnly = process.argv.includes('--check-obs');
let config;
try {
  config = await readChannelConfig();
} catch (error) {
  console.error('STOPPED: ' + error.message);
  process.exit(1);
}
if (!checkObsOnly && !existsSync(config.browserPath)) {
  console.error('STOPPED: Edge was not found. Correct browserPath in ' + config.configFile + '.');
  process.exit(1);
}
if (!existsSync(join(folder, 'node_modules', 'playwright'))) {
  console.error('STOPPED: Run SETUP-NEW-PC.cmd first.');
  process.exit(1);
}
await mkdir(config.logsDirectory, { recursive: true });
await mkdir(config.browserProfile, { recursive: true });
Object.assign(process.env, {
  LIVE_CHANNEL_ID: config.channelId,
  LIVE_MANAGED_CHANNEL_NAME: config.managedChannelName,
  LIVE_GAME_TITLE: config.gameTitle,
  STUDIO_LOAD_SECONDS: String(config.studioLoadSeconds),
  AFTER_GAME_SECONDS: String(config.afterGameSeconds),
  BEFORE_STREAM_SECONDS: String(config.beforeStreamSeconds),
  LIVE_BROWSER_PATH: config.browserPath,
  LIVE_BROWSER_PROFILE: config.browserProfile,
  LIVE_LOGS_DIRECTORY: config.logsDirectory,
  LIVE_LOGIN_COMMAND: config.loginCommand,
  LIVE_CONFIG_FILE: config.configFile,
  CHECK_OBS_ONLY: checkObsOnly ? '1' : '0',
  CHECK_STUDIO_ONLY: process.argv.includes('--check-studio') ? '1' : '0',
  OBS_WEBSOCKET_URL: config.obsWebSocketUrl,
  OBS_WEBSOCKET_SETTINGS: config.obsWebSocketSettings,
  OBS_WEBSOCKET_PASSWORD: config.obsWebSocketPassword || '',
  OBS_PROFILE_NAME: config.obsProfileName,
  OBS_SCENE_COLLECTION: config.obsSceneCollection,
});
try {
  await import('./Live-Automation-OBS.mjs');
} catch (error) {
  const message = 'STOPPED: ' + error.message;
  console.error(message);
  await appendFile(join(config.logsDirectory, 'Live-Automation-OBS.log'), new Date().toISOString() + ' ' + message + '\n').catch(() => {});
  process.exitCode = 1;
}
