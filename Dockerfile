FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS ui
WORKDIR /build
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY web web
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS reader
WORKDIR /src
COPY reader/go.* ./
RUN go mod download
COPY reader/ ./
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /reader . && mkdir /library

FROM debian:bookworm-slim AS runtime
RUN apt-get update -qq && apt-get install -y --no-install-recommends \
    ca-certificates python3 python3-requests python3-bs4 python3-nacl python3-libzim \
    poppler-utils tesseract-ocr tesseract-ocr-eng kiwix-tools unzip && rm -rf /var/lib/apt/lists/*
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1

FROM runtime
COPY collections/ /opt/knowledge/
COPY --from=reader /reader /reader
COPY --from=ui /build/web/dist/ /web/dist/
COPY --from=reader --chown=65532:65532 /library /library
USER 65532:65532
ENV LISTEN=:8080 LIBRARY_DIR=/library
VOLUME ["/library"]
EXPOSE 8080 8081
ENTRYPOINT ["python3", "/opt/knowledge/serve.py"]
