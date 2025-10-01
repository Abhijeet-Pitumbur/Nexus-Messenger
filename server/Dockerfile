# server/Dockerfile

# Nexus Messenger — Server image (multi-stage)
#
# Purpose
# -------
# Compile the TypeScript server in a builder stage and ship a minimal runtime
# image containing compiled JavaScript and production dependencies only.
#
# Notes
# -----
# - Uses workspace-aware, lockfile-based installs for determinism.
# - Only server and shared sources are copied into the builder.

# ───────────────────────────── Stage 1: Build ───────────────────────────────
FROM node:20-alpine AS build
WORKDIR /repo

# Provide manifests so npm can resolve workspaces deterministically.
COPY package*.json ./
COPY client/package.json ./client/
COPY server/package.json ./server/

# Install workspace dependencies per lockfile (root workspace excluded).
RUN npm clean-install --workspaces --include-workspace-root=false

# Copy sources required to build the server.
COPY shared ./shared
COPY server ./server

# Produce a clean TypeScript build for the server workspace.
RUN rm -rf server/dist server/*.tsbuildinfo \
 && npx tsc --project server/tsconfig.build.json --pretty false

# ───────────────────────────── Stage 2: Runtime ─────────────────────────────
FROM node:20-slim
WORKDIR /app

# Enable production mode inside the container.
ENV NODE_ENV=production

# Copy production dependencies and compiled output.
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/server/package.json ./package.json
COPY --from=build /repo/server/dist ./dist

# Expose HTTP and WebSocket ports.
EXPOSE 3000 3001

# Launch the compiled server entry point.
CMD ["node", "dist/server/src/index.js"]
