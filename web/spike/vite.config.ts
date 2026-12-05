// 検証用ページのビルド: npx vite build --config spike/vite.config.ts
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'spike',
  base: './',
  build: { target: 'es2022', outDir: '../dist-spike', emptyOutDir: true },
})
