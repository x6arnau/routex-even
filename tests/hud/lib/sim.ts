// Starts Vite (if needed) and the simulator binary directly, so the process can be killed cleanly
// on Windows (the npm wrapper runs the .exe as a child and leaks it when only node is killed).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sleep } from './automation';

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const DEV_URL = 'http://127.0.0.1:5173/';
export const AUTOMATION_PORT = 9898;

function simBinary(): string {
  const platformPkg = process.platform === 'win32' ? 'sim-win32-x64' : process.platform === 'darwin' ? 'sim-darwin-arm64' : 'sim-linux-x64';
  const exe = process.platform === 'win32' ? 'evenhub-simulator.exe' : 'evenhub-simulator';
  const bin = path.join(APP_DIR, 'node_modules', '@evenrealities', platformPkg, 'bin', exe);
  if (!existsSync(bin)) throw new Error(`simulator binary not found: ${bin}`);
  return bin;
}

async function isUp(url: string): Promise<boolean> {
  try {
    const res = await fetch(url);
    return res.ok;
  } catch {
    return false;
  }
}

function killTree(child: ChildProcess | null): void {
  if (!child?.pid) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGTERM');
}

export interface Harness {
  stop(): void;
}

/** Ensures the Vite dev server answers on 5173; starts it when it doesn't. */
export async function ensureVite(): Promise<ChildProcess | null> {
  if (await isUp(DEV_URL)) return null;
  const child = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['vite', '--host', '0.0.0.0', '--port', '5173', '--strictPort'], {
    cwd: APP_DIR,
    stdio: 'ignore',
    shell: process.platform === 'win32',
  });
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    if (await isUp(DEV_URL)) return child;
    await sleep(300);
  }
  killTree(child);
  throw new Error('vite dev server did not start on 5173');
}

/** Launches the simulator on `DEV_URL + query`. Kill any stale instance first. */
export async function launchSimulator(query: string): Promise<{ child: ChildProcess; stop: () => void }> {
  if (process.platform === 'win32') spawnSync('taskkill', ['/IM', 'evenhub-simulator.exe', '/F'], { stdio: 'ignore' });
  const url = `${DEV_URL}${query ? `?${query}` : ''}`;
  const child = spawn(simBinary(), [url, '--automation-port', String(AUTOMATION_PORT)], {
    cwd: APP_DIR,
    stdio: 'ignore',
    detached: false,
  });
  return { child, stop: () => killTree(child) };
}

export function stopProcess(child: ChildProcess | null): void {
  killTree(child);
}
