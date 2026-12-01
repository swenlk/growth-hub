FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-alpine AS keycloak-setup
WORKDIR /src
COPY scripts/setup-keycloak.ts ./setup-keycloak.ts
RUN npm install --no-audit --no-fund zod@3.24.4 esbuild@0.24.2 \
  && npx esbuild setup-keycloak.ts --bundle --platform=node --format=esm --outfile=/opt/setup-keycloak.mjs

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3002
ENV HOSTNAME=0.0.0.0

RUN apk add --no-cache su-exec \
  && addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 --ingroup nodejs nextjs

COPY docker/web-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

COPY --from=keycloak-setup /opt/setup-keycloak.mjs /opt/keycloak-setup/setup-keycloak.mjs
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

EXPOSE 3002
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]
