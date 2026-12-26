// Global key-down watcher (resources/key-watch.ps1) for live reactive effects while unfocused/minimized.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';

const scriptPath = (name: string): string | null => {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, name), join(__dirname, '../../resources', name), join(app.getAppPath(), 'resources', name)]
    : [join(app.getAppPath(), 'resources', name), join(__dirname, '../../resources', name)];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
};

let child: ChildProcess | null = null;
let users = 0;

export function setKeyWatch(on: boolean, onKey: (vkCode: number) => void, log: (message: string) => void): void {
  if (process.platform !== 'win32') return;
  if (on) {
    users++;
    if (child) return;
    const path = scriptPath('key-watch.ps1');
    if (!path) {
      const msg = `key-watch.ps1 missing (packaged=${app.isPackaged}, resourcesPath=${process.resourcesPath}, appPath=${app.getAppPath()})`;
      console.error('[keyWatch]', msg);
      log(msg);
      return;
    }
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let pending = '';
      let loggedErr = false;
      child.stdout?.on('data', (chunk: Buffer) => {
        try {
          pending += chunk.toString('utf8');
          const lines = pending.split(/\r?\n/);
          pending = lines.pop() ?? '';
          for (const line of lines) {
            const vk = Number(line.trim());
            if (Number.isInteger(vk) && vk > 0 && vk < 256) onKey(vk);
          }
        } catch (e) {
          if (!loggedErr) {
            loggedErr = true;
            const msg = `key-watch callback error: ${(e as Error).message}`;
            console.error('[keyWatch]', msg);
            log(msg);
          }
        }
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        const msg = `key-watch.ps1 stderr: ${chunk.toString('utf8').trim()}`;
        console.error('[keyWatch]', msg);
        log(msg);
      });
      child.on('error', (e) => {
        const msg = `couldn't start key-watch.ps1: ${e.message}`;
        console.error('[keyWatch]', msg);
        log(msg);
      });
      child.on('exit', (code, signal) => {
        if (users > 0 && code !== 0 && signal !== 'SIGTERM') {
          const msg = `key-watch.ps1 exited unexpectedly (code=${code}, signal=${signal})`;
          console.error('[keyWatch]', msg);
          log(msg);
        }
        child = null;
      });
    } catch (e) {
      const msg = `couldn't start key-watch.ps1: ${(e as Error).message}`;
      console.error('[keyWatch]', msg);
      log(msg);
    }
  } else {
    users = Math.max(0, users - 1);
    if (!users && child) { child.kill(); child = null; }
  }
}

export const stopKeyWatch = (): void => { users = 0; child?.kill(); child = null; };
