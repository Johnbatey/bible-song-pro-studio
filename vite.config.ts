import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { copyFileSync, cpSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'fs';
import splashTiming from './src/shared/splash-timing.json';

/* The splash page is a static file with no module script — it is copied into
   dist as it stands — so it cannot import the timing it shares with the two
   sides of the hand-over. Its one token is filled in from
   src/shared/splash-timing.json here: in dev through transformIndexHtml, in a
   build through the copy below. The page's own safety net and the ceiling in
   main.cjs are then the same number by construction. */
const withSplashTiming = (html: string) =>
  html.replace(/__BSP_SETTLE_CAP_MS__/g, String(splashTiming.settlePollCapMs));

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'splash-timing',
      transformIndexHtml: (html) => withSplashTiming(html),
    },
    /* A rule both sides need lives once, in a CommonJS file the main process
       can require. The dev server serves a .cjs as plain text — no exports —
       which left the app a blank page that only `vite build` did not show.
       Turn it into an ES module here so dev and the build agree. */
    {
      name: 'shared-cjs-as-esm',
      enforce: 'pre' as const,
      async transform(code: string, id: string) {
        if (!id.endsWith('.cjs')) return null;
        const { transform } = await import('esbuild');
        const out = await transform(code, { loader: 'js', format: 'esm' });
        return { code: out.code, map: null };
      },
    },
    {
      name: 'copy-html-assets',
      closeBundle() {
        const files = ['splash.html', 'display.html', 'remote.html'];
        const distDir = path.resolve(__dirname, 'dist');
        if (!existsSync(distDir)) mkdirSync(distDir, { recursive: true });
        files.forEach((f) => {
          const src = (f === 'remote.html') ? path.resolve(__dirname, 'public', f) : path.resolve(__dirname, f);
          const dest = path.join(distDir, f);
          try {
            const html = readFileSync(src, 'utf8');
            writeFileSync(dest, f === 'splash.html' ? withSplashTiming(html) : html);
            console.log(`Copied ${f} to dist/`);
          } catch (e) {
            console.warn(`Could not copy ${f}:`, e.message);
          }
        });
        // Copy assets/bibles for bible service access at runtime
        const biblesSrc = path.resolve(__dirname, 'assets/bibles');
        const biblesDest = path.join(distDir, 'assets/bibles');
        if (existsSync(biblesSrc)) {
          cpSync(biblesSrc, biblesDest, { recursive: true });
          console.log('Copied assets/bibles/ to dist/');
        }
        ['fonts', 'themes', 'lowerthirds', 'fixtures'].forEach((dir) => {
          const src = path.resolve(__dirname, 'public', dir);
          const dest = path.join(distDir, dir);
          if (existsSync(src)) {
            cpSync(src, dest, { recursive: true });
            console.log(`Copied ${dir}/ to dist/`);
          }
        });
      },
    },
  ],
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src/renderer'),
      '@shared': path.resolve(__dirname, 'src/shared'),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        splash: path.resolve(__dirname, 'splash.html'),
        audienceDisplay: path.resolve(__dirname, 'audience-display.html'),
        browserDisplay: path.resolve(__dirname, 'browser-display.html'),
        stageDisplay: path.resolve(__dirname, 'stage-display.html'),
        stageDesigner: path.resolve(__dirname, 'stage-designer.html'),
        audienceDisplayFixture: path.resolve(__dirname, 'audience-display-fixture.html'),
        programSurfaceHarness: path.resolve(__dirname, 'program-surface-harness.html'),
        programSurfaceSingle: path.resolve(__dirname, 'program-surface-single.html'),
        autofitRegression: path.resolve(__dirname, 'autofit-regression.html'),
        dockPopout: path.resolve(__dirname, 'dock-popout.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('react') || id.includes('react-dom')) {
              return 'vendor-react';
            }
            if (id.includes('zustand')) {
              return 'vendor-store';
            }
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
