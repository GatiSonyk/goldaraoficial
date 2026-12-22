FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build
FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY server ./server
RUN mkdir -p /data/media && chown -R node:node /data
USER node
EXPOSE 8080
ENV PORT=8080 STORE_CONFIG=/data/catalog.json ORDERS_DB=/data/orders.sqlite
CMD ["node","server/index.mjs"]
