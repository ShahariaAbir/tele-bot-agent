FROM node:22-alpine

ENV NODE_ENV=production
# Prefer IPv4: some hosts have broken IPv6 routes to api.telegram.org, which shows up as ETIMEDOUT.
ENV NODE_OPTIONS=--dns-result-order=ipv4first
WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

COPY --chown=node:node index.js advanced-tools.js ./
COPY --chown=node:node agent ./agent
COPY --chown=node:node tools ./tools

USER node
CMD ["npm", "start"]
