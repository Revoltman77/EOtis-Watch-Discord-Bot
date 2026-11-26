FROM node:22-bookworm-slim

WORKDIR /app

# ca-certificates pour TLS strict, fontconfig + DejaVu pour le rendu texte SVG (sharp/librsvg)
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    fontconfig \
    fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/* \
    && fc-cache -f

COPY package*.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY . .

RUN mkdir -p /app/data /app/logs /app/assets/cache

ENV NODE_ENV=production \
    TZ=Europe/Paris \
    DB_PATH=/app/data/history.sqlite \
    LOG_DIR=/app/logs

CMD ["node", "bot.js"]
