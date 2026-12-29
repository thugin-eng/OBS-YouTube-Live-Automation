import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const folder = dirname(fileURLToPath(import.meta.url));

export async function readChannelConfig() {
  const configFile = 'config.json';
  const path = join(folder, configFile);
  if (!existsSync(path)) throw new Error('Copy config.example.json to config.json and fill in your channel details.');
  const config = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  if (config.mode !== 'OBS' || !/^UC[\w-]{22}$/.test(config.channelId)) {
    throw new Error('Set channelId in config.json to the 24-character YouTube channel ID starting with UC.');
  }
  for (const key of ['managedChannelName','gameTitle','obsProfileName','obsSceneCollection','streamAppPath']) {
    if (typeof config[key] !== 'string' || !config[key].trim()) throw new Error('Fill in ' + key + ' in config.json.');
    config[key] = config[key].trim();
  }
  const port = /^ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(config.obsWebSocketUrl)?.[1];
  if (!port || Number(port) < 1024 || Number(port) > 65535) {
    throw new Error('Use ws://127.0.0.1:4457 or another local port from 1024 to 65535.');
  }
  for (const key of ['studioLoadSeconds','afterGameSeconds','beforeStreamSeconds']) {
    if (!Number.isFinite(config[key]) || config[key] <= 0) throw new Error(key + ' must be a positive number.');
  }
  const edgePaths = [config.browserPath, process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .map((path, index) => index === 0 || !path ? path : join(path, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  const obsSettingsRoot = join(folder, 'obs-portable', 'config');
  const obsWebSocketSettings = obsSettingsRoot
    ? join(obsSettingsRoot, 'obs-studio', 'plugin_config', 'obs-websocket', 'config.json')
    : '';
  return {
    ...config,
    obsWebSocketSettings,
    browserPath: edgePaths.find((path) => path && existsSync(path)) || config.browserPath,
    configFile,
    browserProfile: join(folder, 'profiles', 'youtube-automation-edge-profile'),
    logsDirectory: join(folder, 'logs'),
    loginCommand: 'LOGIN-FIRST.cmd',
  };
}
