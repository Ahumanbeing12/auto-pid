import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { logApi } from './log-api.ts';

export default defineConfig({
  plugins: [react(), logApi()],
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
});
