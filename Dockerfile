FROM node:26-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src/ ./src/
COPY schemas/ ./schemas/
RUN npm run build && npm prune --omit=dev

FROM node:26-alpine
LABEL org.opencontainers.image.source="https://github.com/hayatky/datacast-for-agents" \
      org.opencontainers.image.description="Extract Japanese digital TV datacast topics as JSON from MPEG-TS or Mirakurun streams" \
      org.opencontainers.image.licenses="MIT"
WORKDIR /app
ENV NODE_ENV=production
COPY package.json LICENSE THIRD_PARTY_NOTICES.md ./
COPY --from=builder /app/node_modules/ ./node_modules/
COPY --from=builder /app/dist/ ./dist/
COPY schemas/ ./schemas/
USER node
ENTRYPOINT ["node", "/app/dist/cli/index.js"]
CMD ["--help"]
