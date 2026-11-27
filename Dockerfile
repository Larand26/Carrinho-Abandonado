FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY tsconfig.json ./
COPY src ./src

USER node

# Node roda direto como PID 1 (tsx carregado como loader, sem processo filho).
CMD ["node", "--import", "tsx", "src/index.ts"]
