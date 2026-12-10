interface Assets {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  ASSETS: Assets;
}

const ROOT_ALIASES = new Set([
  '/llms-full.txt',
  '/llms.txt',
  '/openapi.json',
  '/robots.txt',
]);

// Extensionless `api-catalog` would otherwise be served as a binary download.
const ORIGIN_DISCOVERY_TYPES: Record<string, string> = {
  '/.well-known/ard.json': 'application/json',
  '/.well-known/ai-catalog.json': 'application/json',
  '/.well-known/api-catalog': 'application/linkset+json',
};

// The Fumadocs site this one replaced had a hand-written page per endpoint
// group. Each maps to a generated tag page in the OpenAPI reference.
const LEGACY_ENDPOINT_TAGS: Record<string, string> = {
  accounts: 'Accounts',
  'business-transactions': 'Business-Transactions',
  classes: 'Classes',
  contacts: 'Contacts',
  customers: 'Customers',
  departments: 'Departments',
  employees: 'Employees',
  invoices: 'Invoices',
  items: 'Items',
  leads: 'Leads',
  locations: 'Locations',
  organizations: 'Organizations',
  payments: 'Payments',
  'price-lists': 'Price-Lists',
  prospects: 'Prospects',
  revenue: 'Revenue',
  subscriptions: 'Subscriptions',
  subsidiaries: 'Subsidiaries',
  'units-of-measure': 'Units-of-Measure',
  vendors: 'Vendors',
  warehouses: 'Warehouses',
};

/**
 * Where a page URL of the previous docs site lives now, so links and search
 * results that predate the move keep working. Only extensionless page paths
 * are considered: /docs/api/openapi.json is still a real file.
 */
export function legacyRedirect(pathname: string): string | undefined {
  if (/\.[a-z0-9]+$/i.test(pathname)) return undefined;
  const path = pathname.replace(/\/+$/, '');
  if (path === '/docs/quickstart') return '/docs/getting-started';
  if (path === '/docs/api/authentication') return '/docs/authentication';
  const endpoint = /^\/docs\/api\/endpoints\/([^/]+)$/.exec(path);
  if (endpoint) {
    const tag = LEGACY_ENDPOINT_TAGS[endpoint[1] ?? ''];
    return tag ? `/docs/reference/api/tags/${tag}` : '/docs/reference/api';
  }
  if (/^\/docs\/api\/(endpoints|objects)(\/|$)/.test(path)) {
    return '/docs/reference/api';
  }
  if (path === '/docs/api' || path.startsWith('/docs/api/')) {
    return '/docs/api-reference';
  }
  return undefined;
}

/**
 * RFC 9110 content negotiation for one question: does this request prefer
 * Markdown over HTML? Markdown wins only when `text/markdown` is acceptable and
 * outranks every HTML and wildcard range, so browsers never get Markdown by
 * accident. Mirrors the rule Nimbus applies to request-rendered pages; these
 * pages are prebuilt, so its middleware never sees them.
 */
export function prefersMarkdown(accept: string | null): boolean {
  if (!accept) return false;
  let markdown = 0;
  let html = 0;
  for (const range of accept.split(',')) {
    const [rawType = '', ...params] = range.toLowerCase().split(';');
    const type = rawType.trim();
    const q = params
      .map((param) => param.trim())
      .find((param) => /^q\s*=/.test(param))
      ?.replace(/^q\s*=\s*/, '');
    if (q !== undefined && !/^(0(\.\d{0,3})?|1(\.0{0,3})?)$/.test(q)) return false;
    const weight = q === undefined ? 1 : Number(q);
    if (type === 'text/markdown') markdown = Math.max(markdown, weight);
    else if (type === 'text/html' || type === 'text/*' || type === '*/*') {
      html = Math.max(html, weight);
    }
  }
  return markdown > 0 && markdown > html;
}

function withVaryAccept(headers: Headers): void {
  const current = headers.get('vary');
  if (current === '*' || /(^|,)\s*accept\s*(,|$)/i.test(current ?? '')) return;
  headers.set('vary', current ? `${current}, Accept` : 'Accept');
}

export default {
  async fetch(
    request: Request,
    env: Env,
    serveMcp?: () => Promise<Response>
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/docs/mcp' || url.pathname === '/docs/mcp/server-card') {
      return serveMcp
        ? serveMcp()
        : new Response('MCP runtime unavailable', { status: 503 });
    }

    const moved = legacyRedirect(url.pathname);
    if (moved) {
      return Response.redirect(new URL(moved, url).toString(), 301);
    }

    // Nimbus agent discovery (`agents.discovery`) is emitted at the origin
    // root, outside the /docs base, because crawlers only look for it there.
    const originDiscovery = ORIGIN_DISCOVERY_TYPES[url.pathname];

    // The adapter emits these under /docs in dist/client; crawlers and agents
    // also ask for them at the origin root.
    if (ROOT_ALIASES.has(url.pathname)) {
      url.pathname = `/docs${url.pathname}`;
    }
    if (
      !originDiscovery &&
      url.pathname !== '/docs' &&
      !url.pathname.startsWith('/docs/')
    ) {
      return Response.redirect(new URL('/docs', url).toString(), 302);
    }

    // A page URL has no file extension; its Markdown version is the sibling
    // index.md the build emits for every page.
    const isPage =
      !originDiscovery &&
      (request.method === 'GET' || request.method === 'HEAD') &&
      !/\.[a-z0-9]+$/i.test(url.pathname);
    if (isPage && prefersMarkdown(request.headers.get('accept'))) {
      const markdownUrl = new URL(url);
      markdownUrl.pathname = `${url.pathname.replace(/\/+$/, '')}/index.md`;
      const markdown = await env.ASSETS.fetch(new Request(markdownUrl, request));
      if (markdown.ok) {
        const markdownHeaders = new Headers(markdown.headers);
        markdownHeaders.set('content-type', 'text/markdown; charset=utf-8');
        withVaryAccept(markdownHeaders);
        return new Response(markdown.body, {
          status: markdown.status,
          headers: markdownHeaders,
        });
      }
    }

    const response = await env.ASSETS.fetch(new Request(url, request));
    // Asset redirects must retain the public /docs base and proxy origin.
    const headers = new Headers(response.headers);
    if (isPage) withVaryAccept(headers);
    if (originDiscovery && response.ok) {
      headers.set('content-type', originDiscovery);
      headers.set('access-control-allow-origin', '*');
    }
    const location = headers.get('location');
    if (location) {
      const target = new URL(location, url);
      if (target.origin === url.origin) {
        const hasBase =
          target.pathname === '/docs' || target.pathname.startsWith('/docs/');
        const pathname = hasBase
          ? target.pathname
          : `/docs${target.pathname === '/' ? '' : target.pathname}`;
        headers.set('location', `${pathname}${target.search}`);
      }
    }

    return new Response(response.body, { status: response.status, headers });
  },
};
