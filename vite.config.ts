import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The preview picks name.web.tsx before name.tsx, the way the iOS build picks
// name.ios.tsx and the Android build picks name.android.tsx.
export default defineConfig({
  plugins: [react()],
  resolve: {
    extensions: ['.web.tsx', '.web.ts', '.tsx', '.ts', '.mjs', '.js', '.json'],
  },
  server: { port: 5173, strictPort: true },
  build: { sourcemap: true },
})
