import { defineConfig, loadEnv } from 'vite';
import { localEditorApi } from './server/api';

export default defineConfig(({ mode }) => ({
  plugins: [localEditorApi(loadEnv(mode, process.cwd(), ['XROLL_', 'CUEROLL_']))],
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
}));
