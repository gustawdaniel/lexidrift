FROM node:26.15.1-alpine AS builder
WORKDIR /app
RUN npm install -g pnpm@11.13.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ARG VITE_API_URL=https://api.lexidrift.com
ARG VITE_GOOGLE_CLIENT_ID=659003851076-p3f3osumj0la8ug98t11kf7ihek003bg.apps.googleusercontent.com
ENV VITE_API_URL=$VITE_API_URL VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID
RUN pnpm run build

FROM caddy:2-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=builder /app/build /srv
EXPOSE 80
