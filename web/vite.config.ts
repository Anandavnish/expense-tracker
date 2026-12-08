import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'fs';
import path from 'path';

const stubPath = path.resolve(__dirname, './src/utils/emptyStub.ts');
const webTsconfigRaw = fs.readFileSync(path.resolve(__dirname, './tsconfig.json'), 'utf-8');

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  esbuild: {
    tsconfigRaw: webTsconfigRaw,
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'stub-mobile-only-imports',
      enforce: 'pre',
      resolveId(source, importer) {
        const normalizedImporter = importer ? importer.replace(/\\/g, '/') : '';
        if (
          (source.endsWith('geminiService') && normalizedImporter.includes('/app/src/')) ||
          source === 'react-native' ||
          source.startsWith('react-native/') ||
          source.startsWith('expo-') ||
          source.startsWith('@react-native-async-storage/')
        ) {
          return stubPath;
        }
        return null;
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@shared': path.resolve(__dirname, '../app/src'),
      '@logos': path.resolve(__dirname, '../app/assets/logos'),
    },
  },
  server: {
    port: 5173,
    fs: {
      allow: [path.resolve(__dirname, '..')],
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-supabase': ['@supabase/supabase-js'],
          'vendor-icons': ['lucide-react', 'zustand'],
        },
      },
    },
  },
});
