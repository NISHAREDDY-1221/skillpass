FROM node:20-alpine AS builder

WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY services/identity-service/ ./services/identity-service/

RUN npm install
RUN npm run build --workspace=@skillpass/logger
RUN npm run build --workspace=@skillpass/contracts
RUN npm run build --workspace=@skillpass/auth
RUN npm run build --workspace=@skillpass/messaging
RUN npm run build --workspace=@skillpass/identity-service

FROM node:20-alpine AS runner
WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/services/identity-service/dist ./services/identity-service/dist
COPY --from=builder /app/services/identity-service/package.json ./services/identity-service/package.json
COPY --from=builder /app/services/identity-service/prisma ./services/identity-service/prisma

WORKDIR /app/services/identity-service
EXPOSE 4001
CMD ["node", "dist/index.js"]
