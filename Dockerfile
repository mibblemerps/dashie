# syntax=docker/dockerfile:1

# ---- Build: compile the client (Vite) and server (tsc) ----
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- Runtime: production deps + compiled output only ----
FROM node:24-alpine
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DASHIE_CONFIG=data/config.json
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist

# The config lives here; mount a volume over it so settings survive rebuilds.
RUN mkdir -p data && chown node:node data
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/auth').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

CMD ["node", "dist/node/server/index.js"]
