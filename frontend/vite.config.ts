import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // run the backend on :8080 (see README, "Development")
    proxy: { '/api': 'http://localhost:8080' },
  },
});
