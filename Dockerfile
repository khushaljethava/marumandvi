# syntax=docker/dockerfile:1

# ---- build the frontend (Vite + three.js) ----
FROM node:24-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.js ./
COPY web ./web
RUN npm run build

# ---- runtime: the server has zero npm dependencies (node:http + node:sqlite) ----
FROM node:24-alpine
ENV NODE_ENV=production PORT=3000 DB_FILE=/app/data/game.db
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
COPY --chown=node:node cities ./cities
COPY --chown=node:node --from=web /app/web/dist ./web/dist
RUN mkdir -p /app/data && chown node:node /app/data
USER node
VOLUME ["/app/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://localhost:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
