FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM python:3-alpine
WORKDIR /app
# Distributor security patches for the OS libraries in the served image.
RUN apk upgrade --no-cache
COPY --from=build /app/dist ./
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh
ENV PORT=3000
EXPOSE 3000
# Writes /app/config.js from runtime env vars, then serves on 0.0.0.0:$PORT.
CMD ["docker-entrypoint.sh"]
