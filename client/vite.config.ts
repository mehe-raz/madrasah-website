import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { buildPrecacheManifest, type BundleItem } from './build-tools/precacheManifest.ts'

// Writes dist/precache-manifest.json: the list of files public/sw.js downloads
// ahead of time (per audience: staff / guardian) so pages never opened online
// still open offline. Logic lives in build-tools/precacheManifest.ts (tested).
function precacheManifestPlugin(): Plugin {
  return {
    name: 'madrasah-precache-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      // A problem here must never break the production build: without the file the
      // service worker simply skips the pre-download and the app works as before.
      try {
        const items: BundleItem[] = Object.values(bundle).map((out) => {
          const o = out as unknown as {
            type: 'chunk' | 'asset'
            fileName: string
            imports?: string[]
            dynamicImports?: string[]
            facadeModuleId?: string | null
            isEntry?: boolean
            isDynamicEntry?: boolean
            code?: string
            source?: string | Uint8Array
          }
          const size = o.type === 'chunk' ? (o.code?.length ?? 0) : (o.source?.length ?? 0)
          return { ...o, size }
        })
        const manifest = buildPrecacheManifest(items, {
          staff: { match: /[\\/]src[\\/](modules[\\/]|pages[\\/](Login|ResetPassword)\.tsx$)/ },
          guardian: { match: /[\\/]src[\\/]pages[\\/]guardian[\\/]/ },
        })
        const kb = (n: number) => `${Math.round(n / 1024)} KB`
        console.log(
          `[precache] staff ${manifest.groups.staff.length} files (${kb(manifest.bytes.staff)} raw), ` +
            `guardian ${manifest.groups.guardian.length} files (${kb(manifest.bytes.guardian)} raw)` +
            (manifest.fallback.length ? ` — WARNING: ${manifest.fallback.join(', ')} fell back to "everything"` : '')
        )
        this.emitFile({ type: 'asset', fileName: 'precache-manifest.json', source: JSON.stringify(manifest) })
      } catch (err) {
        console.warn('[precache] skipped — could not build the file list:', err)
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), precacheManifestPlugin()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Split heavy/stable third-party code into its own chunks so the
        // browser can cache them separately from app code. React itself
        // rarely changes between deploys, and recharts is only needed on
        // pages with charts — bundling both into every page's chunk meant
        // a full re-download on every app update even when neither library
        // changed.
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('recharts')) return 'charts'
            if (
              id.includes('react-dom') ||
              id.includes('/react/') ||
              id.includes('react-router-dom')
            ) return 'react-vendor'
          }
        },
      },
    },
  },
})
