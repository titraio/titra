#!/usr/bin/env bash
set -euo pipefail

remote=${1:?repository remote required}
source_json=${2:?coverage JSON required}
branch=coverage-data
filename=server-api-coverage-badge.json

# Validate exactly the data schema produced by the passing server test job.
canonical=$(node - "$source_json" <<'NODE'
const { readFileSync } = require('node:fs')
const badge = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const match = /^(\d+(?:\.\d+)?)% lines$/.exec(badge?.message ?? '')
if (badge.schemaVersion !== 1 || badge.label !== 'Server API coverage' ||
    !match || Number(match[1]) < 90 || Number(match[1]) > 100 || badge.color !== 'brightgreen') {
  throw new Error('Invalid published server coverage badge')
}
console.log(JSON.stringify({ schemaVersion: 1, label: badge.label, message: badge.message, color: badge.color }))
NODE
)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
git init --quiet --initial-branch="$branch"
git remote add origin "$remote"
if git ls-remote --exit-code origin "refs/heads/$branch" >/dev/null; then
  git fetch --quiet --depth=1 origin "refs/heads/$branch"
  git switch --quiet -C "$branch" FETCH_HEAD
  [[ $(git ls-files) == "$filename" ]] || { echo 'Unexpected files on coverage-data branch' >&2; exit 1; }
else
  status=$?
  [[ $status == 2 ]] || exit "$status"
fi
printf '%s\n' "$canonical" > "$filename"
git add "$filename"
if git diff --cached --quiet; then
  echo 'Coverage already current'
  exit 0
fi
git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' commit --quiet -m 'Update server API coverage data'
git push origin "HEAD:refs/heads/$branch"
