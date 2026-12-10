import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so one build works from GitHub Pages subpath, Vite preview, and the Ubuntu launcher (serves dist at /).
  base: './',
  server: {
    port: 3000,
    open: true
  },
  build: {
    target: ['es2020', 'chrome87', 'edge88', 'firefox78', 'safari14'],
    sourcemap: true,
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('@imgly/background-removal')) {
              return 'vendor-imgly-ai';
            }
            if (id.includes('ag-psd')) {
              return 'vendor-ag-psd';
            }
            return 'vendor';
          }
        }
      }
    }
  },
  optimizeDeps: {
    exclude: ['@imgly/background-removal']
  }
});
