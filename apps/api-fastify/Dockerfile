FROM node:22-alpine AS builder

# Bun installs dependencies and runs build scripts; Node stays the runtime.
COPY --from=oven/bun:1.4.5-alpine /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s /usr/local/bin/bun /usr/local/bin/bunx

WORKDIR /app

COPY package.json bun.lock bunfig.toml turbo.json ./
COPY apps ./apps
COPY packages ./packages

RUN bun install --frozen-lockfile
RUN bunx turbo run build --filter=@glapi/api-fastify

FROM node:22-alpine AS runner

WORKDIR /app

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 api

COPY --from=builder --chown=api:nodejs /app/apps/api-fastify/dist ./apps/api-fastify/dist
COPY --from=builder --chown=api:nodejs /app/apps/api-fastify/node_modules ./apps/api-fastify/node_modules
COPY --from=builder --chown=api:nodejs /app/apps/api-fastify/package.json ./apps/api-fastify/package.json
COPY --from=builder --chown=api:nodejs /app/apps/docs/public/api ./apps/docs/public/api
COPY --from=builder --chown=api:nodejs /app/packages ./packages
COPY --from=builder --chown=api:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=api:nodejs /app/package.json ./package.json

USER api

ENV NODE_ENV=production
ENV PORT=3041

EXPOSE 3041

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3041/api/health || exit 1

CMD ["node", "apps/api-fastify/dist/index.js"]
