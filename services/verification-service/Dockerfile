FROM node:20-alpine AS builder

WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY services/verification-service/ ./services/verification-service/

RUN npm install
RUN npm run build --workspace=@skillpass/logger
RUN npm run build --workspace=@skillpass/contracts
RUN npm run build --workspace=@skillpass/auth
RUN npm run build --workspace=@skillpass/messaging
RUN npm run build --workspace=@skillpass/verification-service

FROM node:20-alpine AS runner
WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/services/verification-service/dist ./services/verification-service/dist
COPY --from=builder /app/services/verification-service/package.json ./services/verification-service/package.json
COPY --from=builder /app/services/verification-service/prisma ./services/verification-service/prisma

WORKDIR /app/services/verification-service
EXPOSE 4005
CMD ["node", "dist/index.js"]
