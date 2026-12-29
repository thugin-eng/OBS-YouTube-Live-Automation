import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { readChannelConfig } from './Channel-Config.mjs';

let config;
try {
  config = await readChannelConfig();
} catch (error) {
  console.error('STOPPED: ' + error.message);
  process.exit(1);
}
if (!existsSync(config.browserPath)) {
  console.error(`STOPPED: Edge was not found at ${config.browserPath}.`);
  process.exit(1);
}
const profile = config.browserProfile;
await mkdir(profile, { recursive: true });
const edge = spawn(config.browserPath, [
  `--user-data-dir=${profile}`,
  '--start-maximized',
  'https://studio.youtube.com/channel/' + config.channelId + '/livestreaming',
], { detached: true, stdio: 'ignore' });
edge.once('error', (error) => console.error(`Edge could not start: ${error.message}`));
edge.unref();
console.log('Edge opened with the dedicated automation profile.');
console.log('Sign in, verify channel ' + config.channelId + ' in YouTube Studio, then close every dedicated Edge window.');
