import { execFile } from 'node:child_process';
import { cp, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { folder, readChannelConfig } from './Channel-Config.mjs';

const portableRoot = join(folder, 'obs-portable');
const portableExe = join(portableRoot, 'bin', '64bit', 'obs64.exe');

async function preparePortableObs(installedExe) {
  if (await stat(portableExe).then((file) => file.isFile()).catch(() => false)) return;
  await stat(installedExe).catch(() => { throw new Error('OBS was not found at ' + installedExe); });
  const installRoot = resolve(dirname(installedExe), '..', '..');
  const staging = await mkdtemp(join(folder, '.obs-portable-copy-'));
  try {
    for (const directory of ['bin', 'data', 'obs-plugins', 'plugins']) {
      const source = join(installRoot, directory);
      if (directory === 'plugins' && !await stat(source).catch(() => false)) continue;
      await cp(source, join(staging, directory), { recursive: true });
    }
    await stat(join(staging, 'bin', '64bit', 'obs64.exe'));
    try {
      await rename(staging, portableRoot);
    } catch (error) {
      if (!await stat(portableExe).then((file) => file.isFile()).catch(() => false)) throw error;
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

const runPowerShell = promisify(execFile);

async function findPortableObs() {
  const command = 'Get-Process -Name obs64 -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:SECOND_CHANNEL_OBS_EXE } | Sort-Object @{Expression={ if ($_.MainWindowTitle -like "* - Portable Mode - *") { 0 } elseif ($_.MainWindowTitle) { 1 } else { 2 } }}, StartTime -Descending:$false | Select-Object -ExpandProperty Id; exit 0';
  const { stdout } = await runPowerShell('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true,
    env: { ...process.env, SECOND_CHANNEL_OBS_EXE: portableExe },
  });
  const [id] = stdout.trim().split(/\s+/);
  return id && /^\d+$/.test(id) ? id : null;
}

async function openObs(config) {
  const id = await findPortableObs();
  if (id) {
    const command = `
$ErrorActionPreference = 'Stop'
try {
  $p = Get-Process -Id ([int]$env:SECOND_CHANNEL_OBS_PID)
  if ($p.Path -ne $env:SECOND_CHANNEL_OBS_EXE) { throw 'OBS process changed.' }
  Add-Type -Namespace Launcher -Name ObsWindow -MemberDefinition @'
private delegate bool WindowVisitor(IntPtr handle, IntPtr data);
[DllImport("user32.dll")] private static extern bool EnumWindows(WindowVisitor visitor, IntPtr data);
[DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr handle, System.Text.StringBuilder text, int capacity);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr handle);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle, int command);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr handle);
[DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr handle, int index);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr handle, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
public static IntPtr FindPortableWindow(int processId) {
  IntPtr result = IntPtr.Zero;
  EnumWindows(delegate(IntPtr window, IntPtr data) {
    uint owner;
    GetWindowThreadProcessId(window, out owner);
    if (owner != processId) return true;
    var title = new System.Text.StringBuilder(256);
    GetWindowText(window, title, title.Capacity);
    if (!title.ToString().Contains(" - Portable Mode - ")) return true;
    result = window;
    return false;
  }, IntPtr.Zero);
  return result;
}
'@
  $handle = [Launcher.ObsWindow]::FindPortableWindow($p.Id)

  if ($handle -eq 0) { throw 'Portable OBS has no window on this desktop. Open OBS from the Windows notification area if it is still running.' }
  if ([Launcher.ObsWindow]::IsIconic($handle) -or -not [Launcher.ObsWindow]::IsWindowVisible($handle)) {
    [void][Launcher.ObsWindow]::ShowWindow($handle, 9)
  }
  if (-not [Launcher.ObsWindow]::SetForegroundWindow($handle)) {
    $wasTopmost = ([Launcher.ObsWindow]::GetWindowLong($handle, -20) -band 8) -ne 0
    if (-not $wasTopmost -and [Launcher.ObsWindow]::SetWindowPos($handle, [IntPtr](-1), 0, 0, 0, 0, 0x43)) {
      [void][Launcher.ObsWindow]::SetWindowPos($handle, [IntPtr](-2), 0, 0, 0, 0, 0x13)
    }
  }
  if (-not [Launcher.ObsWindow]::IsWindowVisible($handle)) { throw 'The portable OBS window could not be made visible.' }
} catch {
  [Console]::WriteLine($_.Exception.Message)
  exit 1
}
`;
    const encoded = Buffer.from(command, 'utf16le').toString('base64');
    await runPowerShell('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      env: { ...process.env, SECOND_CHANNEL_OBS_PID: id, SECOND_CHANNEL_OBS_EXE: portableExe },
    }).catch((error) => {
      throw new Error(error.stdout?.trim() || 'Could not restore the portable OBS window.');
    });
    console.log('Portable OBS window is visible.');
    return;
  }

  const names = [config.obsProfileName, config.obsSceneCollection];
  if (names.some((name) => /["\x5c\x0d\x0a]/.test(name))) {
    throw new Error('OBS names cannot contain quotes, backslashes or line breaks.');
  }
  const [profile, collection] = names.map((name) => '"' + name + '"');
  const port = new URL(config.obsWebSocketUrl).port;
  const args = [
    '--portable', '--multi', '--disable-shutdown-check', '--disable-updater',
    '--profile', profile, '--collection', collection, '--websocket_port', port,
  ].join(' ');
  const command = 'Start-Process -FilePath $env:SECOND_CHANNEL_OBS_EXE -ArgumentList $env:SECOND_CHANNEL_OBS_ARGS -WorkingDirectory $env:SECOND_CHANNEL_OBS_DIR -WindowStyle Normal -ErrorAction Stop';
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: false,
    env: { ...process.env, SECOND_CHANNEL_OBS_EXE: portableExe, SECOND_CHANNEL_OBS_DIR: dirname(portableExe), SECOND_CHANNEL_OBS_ARGS: args },
  });
  console.log('Opened the portable OBS window for the configured channel.');
}

try {
  const config = await readChannelConfig();
  const installedExe = resolve(folder, config.streamAppPath);
  await preparePortableObs(installedExe);
  await openObs(config);
} catch (error) {
  console.error('STOPPED: ' + error.message);
  process.exitCode = 1;
}
