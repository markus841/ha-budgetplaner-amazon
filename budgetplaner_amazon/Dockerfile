# Home-Assistant-Add-on: Node + Chromium (Playwright). Version muss zu "playwright" in package.json passen.
FROM mcr.microsoft.com/playwright:v1.60.0-noble
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY src ./src
ENV NODE_ENV=production DATA_DIR=/data TZ=Europe/Berlin
CMD ["node", "src/server.mjs"]
