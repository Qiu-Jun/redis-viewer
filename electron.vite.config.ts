import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import Components from 'unplugin-vue-components/vite'
import { NaiveUiResolver } from 'unplugin-vue-components/resolvers'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    // 目录结构按技术方案使用 electron/main、electron/preload（默认入口在 src/ 下，需显式指定）
    build: {
      lib: { entry: resolve('electron/main/index.ts') }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      lib: { entry: resolve('electron/preload/index.ts') }
    }
  },
  renderer: {
    root: 'src',
    build: {
      rollupOptions: {
        input: resolve('src/index.html')
      }
    },
    resolve: {
      alias: { '@': resolve('src') }
    },
    plugins: [
      vue(),
      // 自动按需导入 Naive UI 组件
      Components({
        resolvers: [NaiveUiResolver()],
        dts: 'src/components.d.ts'
      })
    ]
  }
})
