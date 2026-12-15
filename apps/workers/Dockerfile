# Build stage
FROM node:22-alpine AS builder

# Bun installs dependencies and runs build scripts; Node stays the runtime.
COPY --from=oven/bun:1.4.5-alpine /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s /usr/local/bin/bun /usr/local/bin/bunx

WORKDIR /app

# Copy workspace configuration
COPY package.json bun.lock bunfig.toml turbo.json ./

# A frozen Bun install needs every workspace listed in bun.lock to be present.
COPY apps ./apps
COPY packages ./packages

# Install only what the workers app and the workspaces it depends on need
RUN bun install --frozen-lockfile --filter @glapi/workers

# Build the workers package
RUN bun run --cwd apps/workers build

# Production stage
FROM node:22-alpine AS runner

WORKDIR /app

# Create non-root user
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 workers

# Copy built artifacts
COPY --from=builder /app/apps/workers/dist ./dist
COPY --from=builder /app/apps/workers/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages

# Set ownership
RUN chown -R workers:nodejs /app

USER workers

# Environment defaults
ENV NODE_ENV=production
ENV METRICS_PORT=9090
ENV LOG_LEVEL=info

# Expose metrics port
EXPOSE 9090

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:9090/health || exit 1

# Run the worker
CMD ["node", "dist/index.js"]
