import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Stamp every production build with a content-derived service-worker
      // version so a new release cannot reuse an older static cache.
      {
        name: 'pwa-build-version',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) return;
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const swPath = path.resolve(distDir, 'sw.js');
          const indexPath = path.resolve(distDir, 'index.html');
          if (!fs.existsSync(swPath) || !fs.existsSync(indexPath)) return;
          const inputs = [indexPath, path.resolve(distDir, 'manifest.webmanifest'),
            path.resolve(distDir, 'offline.html')];
          const iconDir = path.resolve(distDir, 'pwa');
          if (fs.existsSync(iconDir)) {
            inputs.push(...fs.readdirSync(iconDir).sort().map(name => path.resolve(iconDir, name)));
          }
          const hash = createHash('sha256');
          for (const file of inputs) if (fs.existsSync(file)) hash.update(fs.readFileSync(file));
          const digest = hash.digest('hex').slice(0, 12);
          const source = fs.readFileSync(swPath, 'utf8');
          fs.writeFileSync(swPath, source.replaceAll('__PWA_VERSION__', digest));
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: { proxy: { "/api": "http://localhost:8080", "/playlists": "http://localhost:8080" } },
  };
});
