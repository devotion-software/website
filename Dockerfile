# syntax=docker/dockerfile:1
FROM oven/bun:1-slim
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY server ./server
COPY scripts ./scripts
COPY drizzle ./drizzle
COPY public ./public
COPY private ./private
COPY brand-assets ./brand-assets

USER bun
EXPOSE 3000
# Healthy when /health answers 200 (the database works). Bun does the request: the image has no curl or wget.
# Turn Coolify's own health check off so this one is used. The start period covers migrations.
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 CMD ["bun", "scripts/healthcheck.ts"]
# Apply migrations, then serve the site and API.
CMD ["bun", "run", "start"]
