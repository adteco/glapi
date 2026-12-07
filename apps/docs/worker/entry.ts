import astro from '@astrojs/cloudflare/entrypoints/server';
import gateway from './index';

export default {
  fetch(...args: Parameters<typeof astro.fetch>) {
    const [request, env] = args;
    return gateway.fetch(request, env, () => astro.fetch(...args));
  },
};
