import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const here = path.dirname(new URL(import.meta.url).pathname);

const API_TARGET = process.env.SAVE_EDITOR_API ?? 'http://127.0.0.1:3082';
const pkg = JSON.parse(fs.readFileSync(path.resolve(here, 'package.json'), 'utf8')) as { version?: string };
const APP_VERSION = pkg.version ?? '0.2.0';
const now = new Date();
const pad = (n: number) => String(n).padStart(2, '0');
const BUILD_ID = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
const VERSION_PAYLOAD = JSON.stringify({ version: APP_VERSION, buildId: BUILD_ID, builtAt: now.toISOString() }, null, 2);

/** 构建产物写出 version.json，开发模式同步提供 /version.json 与 /editor/version.json 供前端检测更新。 */
function emitVersionJson(): Plugin {
  return {
    name: 'emit-version-json',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const clean = (req.url ?? '').split('?')[0];
        if (clean === '/version.json' || clean === '/editor/version.json') {
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.setHeader('cache-control', 'no-cache, no-store, must-revalidate');
          res.end(VERSION_PAYLOAD);
          return;
        }
        next();
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: VERSION_PAYLOAD });
    },
  };
}

export default defineConfig({
  root: 'web',
  // 编辑器挂在站点子目录下（mc.huyil.cn/editor/），首页在站点根做功能选择。
  // 需要临时挂到别处时用 SAVE_EDITOR_BASE 覆盖。
  base: process.env.SAVE_EDITOR_BASE ?? '/editor/',
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  plugins: [react(), emitVersionJson()],
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: false },
      // 内容包（含 shards/*.json.br）也走后端，开发模式下 /pack 不再 404
      '/pack': { target: API_TARGET, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        main: path.resolve(here, 'web/index.html'),
        // 浏览器 VFS 自检页（OPFS），用于自动化验收
        vfsTest: path.resolve(here, 'web/vfs-test.html'),
        localWorld: path.resolve(here, 'web/local-world.html'),
      },
    },
  },
});
