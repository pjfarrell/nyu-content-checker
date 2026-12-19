import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The web app only talks to the API (/api -> Express on 3001), never to MySQL.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:3001' } },
})
