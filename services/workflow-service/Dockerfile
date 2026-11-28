FROM node:20-alpine AS builder

WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY services/workflow-service/ ./services/workflow-service/

RUN npm install
RUN npm run build --workspace=@skillpass/logger
RUN npm run build --workspace=@skillpass/contracts
RUN npm run build --workspace=@skillpass/auth
RUN npm run build --workspace=@skillpass/messaging
RUN npm run build --workspace=@skillpass/workflow-service

FROM node:20-alpine AS runner
WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/services/workflow-service/dist ./services/workflow-service/dist
COPY --from=builder /app/services/workflow-service/package.json ./services/workflow-service/package.json
COPY --from=builder /app/services/workflow-service/prisma ./services/workflow-service/prisma

WORKDIR /app/services/workflow-service
EXPOSE 4002
CMD ["node", "dist/index.js"]
