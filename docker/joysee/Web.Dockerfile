FROM nginx:1.27-alpine
ARG BUILD_COMMIT
ARG BUILD_VERSION
LABEL org.opencontainers.image.revision=$BUILD_COMMIT org.opencontainers.image.version=$BUILD_VERSION
COPY dist /opt/canvas-release
COPY docker/canvas-web-entrypoint.sh /usr/local/bin/canvas-web-entrypoint
RUN chmod +x /usr/local/bin/canvas-web-entrypoint
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY docker/canvas-security-headers.conf /etc/nginx/canvas-security-headers.conf
ENTRYPOINT ["/usr/local/bin/canvas-web-entrypoint"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD wget -qO- http://127.0.0.1:3000/ >/dev/null || exit 1
