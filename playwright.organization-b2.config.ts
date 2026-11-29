import {defineConfig} from '@playwright/test';
import base from './playwright.organization-evidence.config';

export default defineConfig({...base,
  testMatch:['organization-b2.spec.ts'],
  timeout:60_000,
  webServer:undefined,
  globalSetup:'./scripts/acceptance/organization-b2-preview.mjs',

  outputDir:'test-results/organization-b2',
  use:{...base.use,trace:'off',screenshot:'off',video:'off'},
});
