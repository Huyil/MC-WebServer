#!/usr/bin/env node
/** 开发模式：同时起后端（tsx watch）与前端（vite），带前缀输出，Ctrl+C 一起退出。 */
import { spawn } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const prefix = (name, color) => (line) => {
  if (!COLOR) return `[${name}] ${line}`;
  return `\x1b[${color}m[${name}]\x1b[0m ${line}`;
};
const web = prefix('web', 36);
const api = prefix('api', 35);

const procs = [];
function run(name, cmd, args, color) {
  const child = spawn(cmd, args, { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = name === 'web' ? web : api;
  const pipe = (stream) => {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) console.log(tag(line));
    });
  };
  pipe(child.stdout);
  pipe(child.stderr);
  child.on('exit', (code) => {
    console.log(tag(`退出（code ${code}）`));
    shutdown(code ?? 0);
  });
  procs.push(child);
  return child;
}

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const p of procs) {
    try {
      p.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

run('api', process.execPath, ['--import', 'tsx', 'watch', 'server/index.ts']);
run('web', process.execPath, [path.join(ROOT, 'node_modules/.bin/vite'), '--host', '127.0.0.1'], 36);

console.log(web('Vite 默认 http://127.0.0.1:5173（/api 代理到 3082）'));
