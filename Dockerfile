FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

COPY --chown=node:node index.js advanced-tools.js ./
COPY --chown=node:node agent ./agent
COPY --chown=node:node tools ./tools

USER node
CMD ["npm", "start"]
