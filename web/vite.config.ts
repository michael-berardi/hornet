import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    minify: "esbuild",
    sourcemap: false,
    cssCodeSplit: false,
    assetsInlineLimit: 4096,
    rollupOptions: {
      output: {
        entryFileNames: "assets/hornet-[hash].js",
        chunkFileNames: "assets/hornet-[hash].js",
        assetFileNames: "assets/hornet-[hash].[ext]"
      }
    }
  },
  server: {
    port: 5173,
    strictPort: true
  }
});
