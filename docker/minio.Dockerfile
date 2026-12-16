FROM golang:1.24-alpine AS build
# The community image and binary archive no longer provide anonymous downloads.
RUN CGO_ENABLED=0 go install github.com/minio/minio@RELEASE.2025-10-15T17-29-55Z

FROM node:22-bookworm-slim
COPY --from=build /go/bin/minio /usr/local/bin/minio
WORKDIR /app
ENTRYPOINT ["minio"]
