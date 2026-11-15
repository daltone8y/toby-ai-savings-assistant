FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM python:3-alpine
WORKDIR /app
# Distributor security patches for the OS libraries in the served image.
RUN echo "os-refresh 2026-11-15" && apk upgrade --no-cache
COPY --from=build /app/dist ./
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY scripts/serve.py /usr/local/bin/serve.py
# Static server sets manifest/service-worker MIME types the stdlib omits on Alpine.
RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
  && addgroup -S toby \
  && adduser -S -G toby -h /app toby \
  && chown -R toby:toby /app
ENV PORT=3000
EXPOSE 3000
# Writes /app/config.js from runtime env vars, then serves on 0.0.0.0:$PORT.
USER toby
CMD ["docker-entrypoint.sh"]
