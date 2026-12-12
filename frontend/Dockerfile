# Bookworm, not Alpine: Vite's Rolldown bindings are optional native packages,
# and npm ci on musl does not install them reliably.
FROM node:22.23.5-bookworm AS build

# The image only builds the static bundle. Cypress stays a devDependency for the
# test environments, but its browser binary is not downloaded here.
ENV CYPRESS_INSTALL_BINARY=0

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginx:1.30.8-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
