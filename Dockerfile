FROM node:22-alpine AS builder

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm ci --omit=dev

FROM node:22-alpine

WORKDIR /usr/src/app

# Install wget for container healthcheck
RUN apk add --no-cache wget

# Create data directory for named volume mounts
RUN mkdir -p /data/fleet && chown -R node:node /data/fleet

USER node

COPY --chown=node:node --from=builder /usr/src/app/node_modules ./node_modules
COPY --chown=node:node package*.json ./
COPY --chown=node:node src/ ./src/

ENV NODE_ENV=production
ENV PORT=3000
ENV DATABASE_DATA_DIR=/data/fleet

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --retries=3 \
  CMD wget -qO- http://localhost:3000/api/health || exit 1

CMD ["node", "src/fleetServer.js"]
