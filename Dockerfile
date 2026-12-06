# syntax=docker/dockerfile:1

# Production build of the API. The lockfile is yarn v1; the node image ships
# yarn 1.x, which reads it.

ARG NODE_VERSION=25-alpine

FROM node:${NODE_VERSION} AS base
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile && yarn cache clean

FROM base AS build
COPY tsconfig.json ./
COPY src ./src
RUN yarn build:ts && yarn install --frozen-lockfile --production && yarn cache clean

FROM node:${NODE_VERSION} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./

# Configuration is read from the environment at boot (src/plugins/config.ts).
# Nothing secret is baked into the image.
USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

# `fastify start` is what `yarn start` runs; `-a 0.0.0.0` makes the server
# reachable from outside the container (the default binds to localhost only).
CMD ["node_modules/.bin/fastify", "start", "--options", "-l", "info", "-a", "0.0.0.0", "dist/app.js"]
