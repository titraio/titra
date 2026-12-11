#!/usr/bin/env bash
# Run the final image (including its entrypoint) against an isolated MongoDB.
set -euo pipefail

image=${1:?Usage: docker-smoke-test.sh IMAGE ARCH}
arch=${2:?Usage: docker-smoke-test.sh IMAGE ARCH}

case "$arch:$(uname -m)" in
  amd64:x86_64|arm64:aarch64) ;;
  *) echo "Expected a native $arch runner" >&2; exit 1 ;;
esac
[[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" == "linux/$arch" ]]

tmp=$(mktemp -d)
network="titra-smoke-${tmp##*.}"
mongo=''
app=''
cleanup() {
  local status=$?
  if (( status != 0 )); then
    [[ -z "$app" ]] || docker logs "$app" >&2 || true
    [[ -z "$mongo" ]] || docker logs "$mongo" >&2 || true
  fi
  [[ -z "$app" ]] || docker rm -f "$app" >/dev/null || true
  [[ -z "$mongo" ]] || docker rm -fv "$mongo" >/dev/null || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

docker network create "$network" >/dev/null
mongo=$(docker run -d --network "$network" --network-alias mongo mongo:8.0)
app=$(docker run -d --network "$network" -p 127.0.0.1::3000 \
  -e ROOT_URL=http://localhost:3000 -e 'MONGO_URL=mongodb://mongo:27017/titra?directConnection=true' "$image")
address=$(docker port "$app" 3000/tcp)
for attempt in {1..60}; do
  if curl -fsS --max-time 3 "http://$address/" -o "$tmp/root.html" 2>/dev/null &&
    grep -Fq '<title>titra - modern open source time tracking</title>' "$tmp/root.html"; then
    echo "titra started and returned its application page on linux/$arch"
    exit 0
  fi
  [[ "$(docker inspect --format '{{.State.Running}}' "$app")" == true ]] || break
  sleep 2
done
echo "titra did not start on linux/$arch" >&2
exit 1
