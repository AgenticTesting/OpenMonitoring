FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY vendor ./vendor
COPY scripts/vendor ./scripts/vendor
RUN npm ci --install-links --ignore-scripts --no-audit --no-fund
COPY vite.openmonitoring.ts tsconfig.json ./
COPY src/openmonitoring ./src/openmonitoring
COPY src/services/issues ./src/services/issues
COPY src/generated/client/worldmonitor/issues ./src/generated/client/worldmonitor/issues
COPY src/config/basemap*.ts src/config/desktop-runtime.ts ./src/config/
COPY convex/_generated ./convex/_generated
COPY shared/qa-workspace.ts shared/product-issues.ts shared/clerk-umd-loader.ts ./shared/
COPY public/data/countries-50m.json ./public/data/
COPY scripts/seed-product-issues.mjs scripts/_html-entities.mjs scripts/check-vite-env-secrets.mjs ./scripts/
COPY scripts/lib/product-issue-sources.mjs scripts/lib/country-centroid.mjs scripts/lib/main-module.mjs ./scripts/lib/
COPY scripts/data/country-centroids.json scripts/data/outbreak-places.json ./scripts/data/
COPY scripts/shared/country-name-to-iso2.cjs scripts/shared/country-names.json scripts/shared/news-catalog.json scripts/shared/rss-allowed-domains.json scripts/shared/publisher-*.js ./scripts/shared/
ARG VITE_CLERK_PUBLISHABLE_KEY
ARG VITE_CONVEX_URL
RUN npm run build && node_modules/.bin/esbuild scripts/seed-product-issues.mjs \
    --bundle --format=esm --platform=node --external:./_seed-utils.mjs \
    --outfile=runtime/seed-product-issues.mjs

# Only the public dashboard, its collector and the small HTTP adapter ship.
FROM node:24-alpine
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/runtime ./scripts
COPY scripts/openmonitoring-server.mjs ./scripts/
COPY api/_openmonitoring.js ./api/
USER node
EXPOSE 3000
CMD ["node", "scripts/openmonitoring-server.mjs"]
