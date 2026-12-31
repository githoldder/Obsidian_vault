FROM node:22-alpine

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

COPY server.js ./
COPY scripts ./scripts
COPY public ./public
COPY data/seed.json ./data/seed.json

RUN mkdir -p /app/data /app/public/uploads \
    && chown -R node:node /app/data /app/public/uploads

USER node
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0

EXPOSE 3000
CMD ["node", "server.js"]
