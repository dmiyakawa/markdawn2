import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  // /restricted/markdawn2/ など、どこに置いても動くよう相対パスにする
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  server: {
    // 開発時は php -S 127.0.0.1:8080 -t ../api で API を動かしておく
    // files/ は scripts/dev-router.php がデータディレクトリから返す
    proxy: { '/api.php': 'http://127.0.0.1:8080', '/files': 'http://127.0.0.1:8080' },
  },
  test: { include: ['src/**/*.test.ts'] },
})
