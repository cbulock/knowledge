import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests',
  testMatch: process.env.COLLECTION_TEST
    ? 'collections.spec.ts'
    : process.env.IMPORT_TEST
      ? 'install.spec.ts'
      : 'reader.spec.ts',
  outputDir: 'artifacts/browser',
  workers: 1,
  timeout: 45000,
  use: {
    baseURL: process.env.READER_URL || 'http://127.0.0.1:8080',
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
})
