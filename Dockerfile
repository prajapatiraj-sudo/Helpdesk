FROM oven/bun:alpine AS base
WORKDIR /usr/src/app

# Install openssl for Prisma engine compatibility on Alpine
RUN apk add --no-cache openssl

# Copy package descriptors and lockfiles
COPY package.json bun.lock ./
COPY core/package.json ./core/
COPY client/package.json ./client/
COPY server/package.json ./server/

# Install dependencies including workspace links
RUN bun install --frozen-lockfile

# Copy all source files
COPY . .

# Build client, core, and server (includes prisma generate)
ENV NODE_ENV=production
RUN bun run build

# Expose production port
EXPOSE 5000

# Run migrations and start the unified server
CMD ["sh", "-c", "bun --cwd server db:migrate:prod && bun --cwd server start"]
