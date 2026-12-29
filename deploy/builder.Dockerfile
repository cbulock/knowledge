FROM node:24-bookworm-slim
WORKDIR /work
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY builder/ builder/
COPY contracts/ contracts/
ENTRYPOINT ["node"]
CMD ["builder/build.ts","/input/dump.xml","/output"]
