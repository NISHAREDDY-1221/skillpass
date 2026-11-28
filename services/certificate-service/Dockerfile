FROM node:20-alpine AS builder

WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY services/certificate-service/ ./services/certificate-service/

RUN npm install
RUN npm run build --workspace=@skillpass/logger
RUN npm run build --workspace=@skillpass/contracts
RUN npm run build --workspace=@skillpass/auth
RUN npm run build --workspace=@skillpass/messaging
RUN npm run build --workspace=@skillpass/certificate-service

FROM node:20-alpine AS runner
WORKDIR /app
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/ ./packages/
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/services/certificate-service/dist ./services/certificate-service/dist
COPY --from=builder /app/services/certificate-service/package.json ./services/certificate-service/package.json
COPY --from=builder /app/services/certificate-service/prisma ./services/certificate-service/prisma

WORKDIR /app/services/certificate-service
EXPOSE 4003
CMD ["node", "dist/index.js"]
