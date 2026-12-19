FROM node:26.15.1 AS builder
ENV METEOR_ALLOW_SUPERUSER=true
WORKDIR /app/
COPY .meteor/release ./.meteor/release
RUN set -eu; \
    meteor_release="$(cat .meteor/release)"; \
    printf '%s\n' "$meteor_release" | grep -Eq '^METEOR@[0-9]+\.[0-9]+(\.[0-9]+)?$'; \
    curl -fsSL --retry 3 "https://install.meteor.com/?release=${meteor_release#METEOR@}" -o /tmp/install-meteor.sh; \
    bash /tmp/install-meteor.sh; \
    rm /tmp/install-meteor.sh
ENV PATH="/root/.meteor:${PATH}"
RUN meteor --version
COPY package.json .
COPY package-lock.json .
COPY rspack.config.js .
RUN meteor npm ci
COPY public/ ./public/
COPY server/ ./server/
COPY client/ ./client/
COPY imports/ ./imports/
COPY .meteor/ ./.meteor/
ENV DISABLE_CLIENT_STATS true
ENV METEOR_DISABLE_OPTIMISTIC_CACHING 1
RUN meteor build /build/ --server-only

FROM node:26.15.1-alpine AS bundle-deps
RUN apk --no-cache add \
	bash \
	g++ \
	make \
	python3
COPY --from=builder /build/*.tar.gz /app/bundle.tar.gz
WORKDIR /app/
RUN tar xzf bundle.tar.gz
# Meteor can generate a package.json that is newer than its shrinkwrap.
RUN cd /app/bundle/programs/server && npm install --prefer-offline --no-audit --omit=dev
RUN rm -rf /app/bundle/programs/server/npm/node_modules/meteor/babel-compiler/node_modules/typescript
RUN rm -rf /app/bundle/programs/server/npm/node_modules/meteor/babel-compiler/node_modules/@babel
RUN rm -rf /app/bundle/programs/server/npm/node_modules/@neovici/nullxlsx/cc-test-reporter
RUN rm -rf /app/bundle/programs/server/npm/node_modules/moment/locale
RUN rm -rf /app/bundle/programs/server/npm/node_modules/moment/dist/locale
RUN rm -rf /app/bundle/programs/server/npm/node_modules/moment/src/locale
RUN find /app/bundle/programs/server/npm/node_modules/astronomia/data/ -type f -not -name "deltat.js" -or -name "vsop87Bearth.js" -delete
RUN find /app/bundle/programs/server/npm/node_modules/astronomia/lib/data/ -type f -not -name "deltat.js" -or -name "vsop87Bearth.js" -delete

FROM node:26.15.1-alpine
RUN apk --no-cache add \
	bash \
	ca-certificates
ENV PORT 3000
EXPOSE 3000
WORKDIR /app/
RUN chown node:node /app
COPY --from=bundle-deps --chown=node:node /app/bundle bundle
COPY entrypoint.sh /docker/entrypoint.sh
USER node
ENTRYPOINT ["/docker/entrypoint.sh"]
CMD ["node", "bundle/main.js"]
