# Build from the repository root: docker build -f server/Dockerfile -t velora-server .
FROM node:22-alpine
WORKDIR /app
COPY src/shared ./src/shared
COPY server ./server
RUN cd server && npm install --omit=dev
EXPOSE 21118
CMD ["node", "server/index.js", "--no-discovery"]
