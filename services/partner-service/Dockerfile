FROM node:20-alpine AS builder

WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY services/partner-service/ ./services/partner-service/

RUN npm install
RUN npm run build --workspace=@skillpass/logger
RUN npm run build --workspace=@skillpass/contracts
RUN npm run build --workspace=@skillpass/auth
RUN npm run build --workspace=@skillpass/messaging
RUN npm run build --workspace=@skillpass/partner-service

FROM node:20-alpine AS runner
WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/services/partner-service/dist ./services/partner-service/dist
COPY --from=builder /app/services/partner-service/package.json ./services/partner-service/package.json
COPY --from=builder /app/services/partner-service/prisma ./services/partner-service/prisma

WORKDIR /app/services/partner-service
EXPOSE 4006
CMD ["node", "dist/index.js"]
