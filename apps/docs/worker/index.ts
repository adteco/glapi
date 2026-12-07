interface Assets {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  ASSETS: Assets;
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

    // The adapter emits static discovery assets under /docs in dist/client.
    if (['/llms-full.txt', '/llms.txt', '/openapi.json'].includes(url.pathname)) {
      url.pathname = `/docs${url.pathname}`;
    }
    if (url.pathname !== '/docs' && !url.pathname.startsWith('/docs/')) {
      return Response.redirect(new URL('/docs', url).toString(), 302);
    }

    const response = await env.ASSETS.fetch(new Request(url, request));
    // Asset redirects must retain the public /docs base and proxy origin.
    const headers = new Headers(response.headers);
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
