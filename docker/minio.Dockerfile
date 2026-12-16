FROM golang:1.24-alpine AS build
# The community image and binary archive no longer provide anonymous downloads.
RUN CGO_ENABLED=0 go install github.com/minio/minio@RELEASE.2025-10-15T17-29-55Z

FROM golang:1.24-alpine AS cli
RUN CGO_ENABLED=0 go install github.com/minio/mc@RELEASE.2025-08-13T08-35-41Z

FROM node:22-bookworm-slim AS server
COPY --from=build /go/bin/minio /usr/local/bin/minio
WORKDIR /app
ENTRYPOINT ["minio"]

FROM node:22-bookworm-slim AS provision
COPY --from=cli /go/bin/mc /usr/local/bin/mc
COPY docker/provision-runtime.mjs /app/provision-runtime.mjs
ENTRYPOINT ["node", "/app/provision-runtime.mjs"]
