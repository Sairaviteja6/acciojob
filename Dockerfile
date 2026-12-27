FROM node:24-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY server ./server
COPY web ./web
COPY twiggy_genie_v1 ./twiggy_genie_v1

RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000
ENV DB_PATH=/app/data/twiggy.db

EXPOSE 3000

CMD ["npm", "start"]
