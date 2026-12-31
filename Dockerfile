FROM node:24-bookworm-slim AS build
WORKDIR /app
# The UI package is pinned to a public Git commit in the lockfile.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/* \
    && git config --global url.https://github.com/.insteadOf ssh://git@github.com/
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY vite.config.ts tsconfig.json tsconfig.server.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4747 \
    DYM_DATA_DIR=/data/state \
    PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
COPY --from=build /app/node_modules ./node_modules
# Install the matching Chromium headless shell and its shared libraries for offline PDF export.
RUN node node_modules/playwright/cli.js install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o node -g node /data
COPY package.json LICENSE ./
COPY bin/deungyongmun.js ./bin/
COPY --from=build /app/dist ./dist
ENV HOME=/tmp
USER 1000:1000
EXPOSE 4747
CMD ["node", "bin/deungyongmun.js"]
