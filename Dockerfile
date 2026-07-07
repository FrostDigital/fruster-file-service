# Start from a base Node.js image
FROM node:26-bookworm-slim

# Install FFmpeg
RUN apt-get update && \
    apt-get install -y ffmpeg && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

ARG SOURCE_VERSION=na
ENV SOURCE_VERSION=$SOURCE_VERSION

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build && npm prune --omit=dev

EXPOSE 3200

CMD ["npm", "run", "start:dist"]
