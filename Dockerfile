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
# Apply migrations, then serve the site and API.
CMD ["bun", "run", "start"]
