import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { viteStaticCopy } from "vite-plugin-static-copy";

export default defineConfig({
  plugins: [
    vue(),
    viteStaticCopy({
      targets: [
        ...["cmaps", "iccs", "standard_fonts", "wasm"].map((folder) => ({
          src: "node_modules/pdfjs-dist/" + folder + "/**/*",
          dest: "vendor/pdfjs/" + folder,
          rename: { stripBase: 3 },
        })),
        { src: "node_modules/pdfjs-dist/LICENSE", dest: "vendor/pdfjs", rename: { stripBase: true } },
        { src: "node_modules/pdfjs-dist/build/pdf.worker.min.mjs", dest: "vendor/pdfjs", rename: { stripBase: true } },
        { src: "node_modules/mathjax-full/{es5/tex-svg-full.js,LICENSE}", dest: "vendor/mathjax", rename: { stripBase: true } },
      ],
    }),
  ],
  server: {
    host: "127.0.0.1",
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:" + (process.env.READER_PORT || 17321), changeOrigin: false } },
  },
});
