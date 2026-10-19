# ==============================================================================
# MULTI-STAGE DOCKERFILE - BACKEND NESTJS
# ==============================================================================

# Stage 1: Build & Compile
FROM node:20-alpine AS builder

WORKDIR /app

# Cài đặt công cụ build cần thiết cho bcrypt native
RUN apk add --no-cache python3 make g++

ENV DATABASE_URL="postgresql://postgres:postgrespassword@localhost:5432/face_shift_db?schema=public"

COPY package*.json ./
COPY prisma ./prisma/

RUN npm ci
RUN npx prisma generate

COPY . .
RUN npm run build

# Stage 2: Production Runner
FROM node:20-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

# Cài đặt OpenSSL cho Prisma client trên Alpine
RUN apk add --no-cache openssl

COPY package*.json ./
RUN npm ci --omit=dev

# Copy generated Prisma Client & build artifacts từ builder
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/prisma ./prisma

EXPOSE 3000

CMD ["node", "dist/main.js"]
