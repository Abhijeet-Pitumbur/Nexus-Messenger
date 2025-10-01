# client/Dockerfile

# Nexus Messenger — Client image (multi-stage)
#
# Purpose
# -------
# Build the Vite/React SPA and serve compiled static assets via Nginx.
#
# Notes
# -----
# - Workspace manifests are copied first to maximize layer caching.
# - The runtime stage contains only the built assets and Nginx.

# ─────────────────────────── Stage 1: Build (Vite) ──────────────────────────
FROM node:20-alpine AS builder
WORKDIR /repo

# Provide manifests up front for reproducible, cacheable installs.
COPY package*.json ./
COPY client/package.json ./client/
COPY server/package.json ./server/

# Install per lockfile across workspaces (root install disabled).
RUN npm clean-install --workspaces --include-workspace-root=false

# Copy sources required to build the client.
COPY client ./client
COPY shared ./shared

# Produce the optimized client build into /repo/client/dist.
WORKDIR /repo/client
RUN npm run build

# ────────────────────────── Stage 2: Runtime (Nginx) ────────────────────────
FROM nginx:1.27-alpine
WORKDIR /usr/share/nginx/html

# Replace default site content with compiled assets.
RUN rm -rf ./*
COPY --from=builder /repo/client/dist ./

# Expose HTTP and start Nginx in the foreground.
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
