import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // './' keeps the build usable from a subdirectory, which is how docs/demo
  // is served straight out of the repo.
  base: process.env.VITE_BASE ?? '/',
})
