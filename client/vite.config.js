import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { getApiPort, getPreferredApiHost } from '../shared/apiHost.mjs';

const serverDotenvPath = path.resolve(__dirname, '../server/.env');

if (fs.existsSync(serverDotenvPath)) {
  dotenv.config({
    path: serverDotenvPath,
    override: true
  });
}

export default defineConfig(() => {
  const apiPort = getApiPort();
  const apiHost = getPreferredApiHost();

  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/nmfr-test': {
          target: `http://${apiHost}:${apiPort}`,
          xfwd: true
        },
        '/requirements-test': {
          target: `http://${apiHost}:${apiPort}`,
          xfwd: true
        },
        '/outlier-test': {
          target: `http://${apiHost}:${apiPort}`,
          xfwd: true
        },
        '/labor-test': {
          target: `http://${apiHost}:${apiPort}`,
          xfwd: true
        },
        '/dbm-diagnostics': {
          target: `http://${apiHost}:${apiPort}`,
          changeOrigin: true
        },
        '/cost-diagnostics': {
          target: `http://${apiHost}:${apiPort}`,
          changeOrigin: true
        },
        '/labor-diagnostics': {
          target: `http://${apiHost}:${apiPort}`,
          changeOrigin: true
        },
        '/headers': {
          target: `http://${apiHost}:${apiPort}`,
          changeOrigin: true
        },
        '/api': {
          target: `http://${apiHost}:${apiPort}`,
          changeOrigin: true
        }
      }
    }
  };
});
