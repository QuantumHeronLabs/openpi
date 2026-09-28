import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'electron-vite'
import solidPlugin from 'vite-plugin-solid'

const rootDir = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  main: {
    build: {
      outDir: 'out/main',
      rollupOptions: {
        input: {
          index: path.resolve(rootDir, 'electron/main.ts'),
          piSidecar: path.resolve(rootDir, 'electron/pi/sidecar.ts'),
        },
        output: {
          // Electron can keep the main process alive while electron-vite
          // rebuilds its lazy hosts. Stable chunk paths prevent that process
          // from retaining an old hashed import to a file the next build
          // removed.
          chunkFileNames: 'chunks/[name].js',
        },
        external: [
          '@lydell/node-pty',
          'better-sqlite3',
          '@earendil-works/pi-coding-agent',
          '@ff-labs/fff-node',
          'ffi-rs',
          // ssh2 loads native crypto helpers through CommonJS require(). Keep
          // it external so Electron's ESM main entry never inlines that loader.
          'ssh2',
          // ws has optional native accelerators. Keep its package resolver intact
          // instead of bundling Vite's optional-peer dependency stubs into main.
          'ws',
        ],
      },
    },
  },
  preload: {
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: {
          index: path.resolve(rootDir, 'electron/preload.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].js',
        },
      },
    },
  },
  renderer: {
    root: '.',
    plugins: [solidPlugin()],
    server: {
      host: '127.0.0.1',
      // Windows reserves the default 5173 range on this workstation.
      port: 25164,
    },
    resolve: {
      alias: {
        '@': path.resolve(rootDir, 'src'),
        '@icons': path.resolve(rootDir, 'icons'),
        'virtua/solid': path.resolve(rootDir, 'node_modules/virtua/lib/solid/index.js'),
      },
    },
    build: {
      outDir: 'out/renderer',
      rollupOptions: {
        input: {
          index: path.resolve(rootDir, 'index.html'),
        },
      },
    },
  },
})
