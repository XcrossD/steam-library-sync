# Stage 1: Build backend TypeScript and frontend React SPA
FROM node:24-slim AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY web/package.json web/package-lock.json* ./web/
RUN npm --prefix web ci

COPY tsconfig.json ./
COPY src ./src
COPY web ./web

RUN npm run build

# Stage 2: Minimal runtime image (no native compilation required)
FROM node:24-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    DATA_DIR=/data \
    HOST=0.0.0.0 \
    PORT=3847

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist

VOLUME ["/data"]
EXPOSE 3847

ENTRYPOINT ["node", "dist/cli/index.js"]
CMD ["serve"]
