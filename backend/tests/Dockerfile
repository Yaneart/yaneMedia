FROM node:24.18.0-bookworm-slim AS client
WORKDIR /client
RUN npm install --no-audit --no-fund pg@8.23.0 ws@8.23.2 web-push@4.0.0

FROM yanemedia-test:public
COPY --from=client /usr/local/bin/node /usr/local/bin/
COPY --from=client /client/node_modules node_modules
COPY *.cjs ./
