import { defineConfig } from 'vite';

export default defineConfig({
    root: './src',
    publicDir: '../public',
    base: './',
    build: {
        outDir: '../dist',
        emptyOutDir: true,
        minify: false,
        cssMinify: false,
        reportCompressedSize: false,
        chunkSizeWarningLimit: 1600,
        rollupOptions: {
            input: {
                main: './src/index.html'
            }
        }
    },
    server: {
        port: 1430,
        strictPort: true
    }
});
