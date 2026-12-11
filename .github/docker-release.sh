#!/usr/bin/env bash
# Operate on already smoke-tested local images, never rebuild for publication.
set -euo pipefail

operation=${1:?Usage: docker-release.sh stage|promote|verify REPOSITORY TAG STATE_DIR}
repo=${2:?Missing repository}
tag=${3:?Missing version tag}
state=${4:?Missing state directory}
case "$repo" in kromit/titra|titraio/titra) ;; *) exit 1 ;; esac
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]

manifest_digest() {
  local digest
  digest=$(docker buildx imagetools inspect --format '{{.Manifest.Digest}}' "$1") || return 1
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  printf '%s\n' "$digest"
}

verify_platforms() {
  local reference=$1 amd64=$2 arm64=$3
  docker buildx imagetools inspect --raw "$reference" |
    jq -e --arg amd64 "$amd64" --arg arm64 "$arm64" '
      (.manifests | length) == 2 and
      any(.manifests[]; .platform.os == "linux" and .platform.architecture == "amd64" and .digest == $amd64) and
      any(.manifests[]; .platform.os == "linux" and .platform.architecture == "arm64" and .digest == $arm64)
    ' >/dev/null
}

state_file="$state/${repo%%/*}.digest"
case "$operation" in
  stage)
    digests=()
    for arch in amd64 arm64; do
      image="titra-smoke:$arch"
      variant="$repo:$tag-$arch"
      [[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" == "linux/$arch" ]]
      config_digest=$(docker image inspect --format '{{.Id}}' "$image")
      docker tag "$image" "$variant"
      docker push "$variant"
      digest=$(manifest_digest "$variant")
      remote_config=$(docker buildx imagetools inspect --raw "$repo@$digest" | jq -er '.config.digest')
      [[ "$config_digest" == "$remote_config" ]]
      digests+=("$digest")
    done
    docker buildx imagetools create --tag "$repo:$tag" "$repo@${digests[0]}" "$repo@${digests[1]}"
    digest=$(manifest_digest "$repo:$tag")
    verify_platforms "$repo@$digest" "${digests[0]}" "${digests[1]}"
    mkdir -p "$state"
    printf '%s\n' "$digest" > "$state_file"
    ;;
  promote|verify)
    # Both repositories must have completed the staging checks before either
    # mutable latest tag can be written.
    [[ -s "$state/kromit.digest" && -s "$state/titraio.digest" ]]
    digest=$(cat "$state_file")
    [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
    [[ "$(manifest_digest "$repo:$tag")" == "$digest" ]]
    if [[ "$operation" == promote ]]; then
      for namespace in kromit titraio; do
        [[ "$(manifest_digest "$namespace/titra:$tag")" == "$(cat "$state/$namespace.digest")" ]]
      done
      docker buildx imagetools create --tag "$repo:latest" "$repo@$digest"
    fi
    [[ "$(manifest_digest "$repo:latest")" == "$digest" ]]
    ;;
  *)
    exit 1
    ;;
esac
