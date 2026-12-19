# The app: Express API + built web app + pipeline. MySQL runs in its own container (docker-compose.yml).
# Debian-based image: the local embedding model's runtime (onnxruntime) needs glibc.
FROM node:24-slim
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# The Prisma client is generated from the committed schema; generate reads no database, so a placeholder URL is enough.
RUN DATABASE_URL=mysql://build:build@localhost:3306/build npx prisma generate \
 && npm run build \
 && mkdir -p data/lake data/inbox node_modules/@huggingface/transformers/.cache \
 && chown -R node:node data node_modules/@huggingface/transformers/.cache

USER node
EXPOSE 3001
# Copy the saved copies of the blocked starting pages (never overwrites), then start the API.
CMD ["sh", "-c", "npm run demo-pages && npm run api"]
