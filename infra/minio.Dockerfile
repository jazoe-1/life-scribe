# Optional compatibility fixture, built from a pinned upstream source release.
# Upstream community images are no longer anonymously available; this is not a maintained production choice.
FROM golang:1.24.8-bookworm AS builder
ARG MINIO_COMMIT=9e49d5e7a648f00e26f2246f4dc28e6b07f8c84a
RUN git init /src && git -C /src remote add origin https://github.com/minio/minio.git && git -C /src fetch --depth 1 origin "$MINIO_COMMIT" && git -C /src checkout --detach FETCH_HEAD
WORKDIR /src
RUN CGO_ENABLED=0 go build -trimpath -o /out/minio .

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=builder /out/minio /usr/local/bin/minio
COPY --from=builder /src/LICENSE /licenses/minio.LICENSE
RUN mkdir -p /data
EXPOSE 9000 9001
ENTRYPOINT ["/usr/local/bin/minio"]
CMD ["server", "/data", "--console-address", ":9001"]
