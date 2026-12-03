# 阶段一：构建前端静态资源
FROM node:22-alpine AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# 阶段二：编译静态链接的 Linux musl 服务端二进制
FROM rust:1-bookworm AS rust-builder
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends \
    musl-tools \
    linux-libc-dev \
    perl \
    make \
    pkg-config \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates/ ./crates/

RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) MUSL_TARGET="x86_64-unknown-linux-musl"; GNU_INC="/usr/include/x86_64-linux-gnu" ;; \
      arm64) MUSL_TARGET="aarch64-unknown-linux-musl"; GNU_INC="/usr/include/aarch64-linux-gnu" ;; \
      *) echo "不支持的目标架构: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    rustup target add "${MUSL_TARGET}"; \
    TARGET_ENV="$(echo "${MUSL_TARGET}" | tr '-' '_')"; \
    export "CC_${TARGET_ENV}=musl-gcc"; \
    export "CFLAGS_${TARGET_ENV}=-idirafter ${GNU_INC}"; \
    export RUSTFLAGS="-C target-feature=+crt-static"; \
    cargo build --release --locked --target "${MUSL_TARGET}" --bin motely; \
    strip "/src/target/${MUSL_TARGET}/release/motely"; \
    cp "/src/target/${MUSL_TARGET}/release/motely" /usr/local/bin/motely

# 阶段三：精简运行时镜像
FROM alpine:3.21 AS runtime
RUN apk add --no-cache ca-certificates tzdata curl \
    && addgroup -S motely \
    && adduser -S -G motely -h /data motely \
    && mkdir -p /data /app/web \
    && chown -R motely:motely /data /app

COPY --from=rust-builder /usr/local/bin/motely /usr/local/bin/motely
COPY --from=web-builder /src/web/dist /app/web/dist

USER motely
WORKDIR /app
EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1

ENTRYPOINT ["/usr/local/bin/motely"]
CMD ["serve", "--addr", "0.0.0.0:8080", "--data-dir", "/data", "--web-dir", "/app/web/dist"]
