FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run typecheck:shop && npm run build && npm prune --omit=dev
FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY server ./server
RUN mkdir -p /data/media && chown -R node:node /data
USER node
EXPOSE 8080
ENV PORT=8080 STORE_CONFIG=/data/catalog.json ORDERS_DB=/data/orders.sqlite
CMD ["node","server/index.mjs"]
