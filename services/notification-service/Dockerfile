FROM node:20-alpine AS builder

WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY services/notification-service/ ./services/notification-service/

RUN npm install
RUN npm run build --workspace=@skillpass/logger
RUN npm run build --workspace=@skillpass/contracts
RUN npm run build --workspace=@skillpass/auth
RUN npm run build --workspace=@skillpass/messaging
RUN npm run build --workspace=@skillpass/notification-service

FROM node:20-alpine AS runner
WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/services/notification-service/dist ./services/notification-service/dist
COPY --from=builder /app/services/notification-service/package.json ./services/notification-service/package.json
COPY --from=builder /app/services/notification-service/prisma ./services/notification-service/prisma

WORKDIR /app/services/notification-service
EXPOSE 4004
CMD ["node", "dist/index.js"]
