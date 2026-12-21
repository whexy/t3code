# Build context: the contents of apps/mcp/dist, the MCP bridge bundled by
# `vp pack`: `bin.mjs` and any chunks it imports.
# The mcp job in .github/workflows/self-hosted-build.yml assembles it.
#
# Port 8787 serves MCP at /mcp, only behind the Cloudflare Access application
# named by T3_MCP_ACCESS_TEAM_DOMAIN and T3_MCP_ACCESS_AUD, which the bridge
# needs to start. Port 8788 is the admin page, which can pair servers: keep it
# private.
FROM node:24-alpine
WORKDIR /app
COPY . ./
RUN mkdir /data && chown node:node /data
USER node
ENV T3_MCP_DATA_DIR=/data T3_MCP_HOST=0.0.0.0 T3_MCP_ADMIN_HOST=0.0.0.0
VOLUME /data
EXPOSE 8787 8788
CMD ["node", "bin.mjs"]
