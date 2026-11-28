FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY apps/frontend/dist ./apps/frontend/dist
COPY apps/frontend/server.cjs ./apps/frontend/server.cjs
COPY apps/frontend/package.json ./apps/frontend/package.json

EXPOSE 5173
WORKDIR /app/apps/frontend
CMD ["node", "server.cjs"]
