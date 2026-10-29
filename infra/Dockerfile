FROM node:22-bookworm-slim
RUN corepack enable && corepack prepare pnpm@10.23.0 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
RUN pnpm install --frozen-lockfile
ENV HOST=0.0.0.0 PORT=4000
EXPOSE 4000
CMD ["pnpm", "--filter", "@life/api", "start"]
