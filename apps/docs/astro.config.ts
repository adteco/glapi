import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import tailwindcss from '@tailwindcss/vite';
import nimbus, { defineConfig as defineNimbusConfig } from '@cloudflare/nimbus-docs';
import { tableScroll } from '@cloudflare/nimbus-docs/markdown';

const config = defineNimbusConfig({
  site: process.env.DOCS_SITE_URL || 'https://docs.glapi.net',
  title: 'GLAPI Documentation',
  description: 'AI-friendly General Ledger and financial subledger API built to run alongside your ERP.',
  locale: 'en',
  agents: {
    discovery: false,
    mcp: true,
  },
  api: [
    {
      collection: 'api',
      label: 'REST API',
      requireOperationId: true,
      spec: './src/api/openapi.json',
    },
  ],
  rendering: { default: 'build' },
  sidebar: {
    items: [
      'index',
      'architecture',
      'getting-started',
      'authentication',
      'ontology-and-extensions',
      {
        label: 'Use Cases',
        items: [
          'use-cases/index',
          'use-cases/saas-asc606',
          'use-cases/construction-projects',
          'use-cases/manufacturing-intercompany',
          'use-cases/distribution-supply-chain',
        ],
      },
      'netsuite-mirror',
      {
        label: 'Platform Features',
        items: [
          'features/magic-inbox',
        ],
      },
      'sdks',
      'api-reference',
      'agents',
    ],
  },
});

export default defineConfig({
  base: '/docs',
  trailingSlash: 'never',
  output: 'static',
  adapter: cloudflare({
    prerenderEnvironment: 'node',
    imageService: { build: 'compile', runtime: 'passthrough' },
  }),
  session: false,
  vite: { plugins: [tailwindcss()] },
  integrations: [
    nimbus(config, {
      rules: {
        'nimbus/frontmatter-shape': 'error',
        'nimbus/internal-link': 'error',
      },
      markdown: { hastPlugins: [tableScroll()] },
    }),
  ],
});
