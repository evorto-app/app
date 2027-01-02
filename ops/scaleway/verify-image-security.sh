#!/usr/bin/env bash

set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly repository_root
tools_directory="$("${repository_root}/ops/scaleway/install-verification-tools.sh")"
readonly tools_directory
export PATH="${tools_directory}:${PATH}"

: "${FONT_AWESOME_TOKEN:?FONT_AWESOME_TOKEN is required for the verified image build}"
command -v docker >/dev/null

bash "${repository_root}/helpers/testing/verify-docker-build-context.sh"

revision="$(git -C "${repository_root}" rev-parse HEAD)"
readonly revision
temporary_directory="$(mktemp -d)"
readonly image="evorto-local-security:${revision}-${temporary_directory##*.}"
trap 'docker image rm --force "${image}" >/dev/null 2>&1 || true; rm -rf "${temporary_directory}"' EXIT

docker build \
  --platform linux/amd64 \
  --secret id=FONT_AWESOME_TOKEN,env=FONT_AWESOME_TOKEN \
  --tag "${image}" \
  "${repository_root}"

"${repository_root}/ops/scaleway/verify-runtime-image.sh" "${image}"

docker build \
  --platform linux/amd64 \
  --secret id=FONT_AWESOME_TOKEN,env=FONT_AWESOME_TOKEN \
  --target source-maps \
  --output "type=local,dest=${temporary_directory}/source-maps" \
  "${repository_root}"
test -s "${temporary_directory}/source-maps/source-maps.tar.gz"

syft "${image}" \
  --output "spdx-json=${temporary_directory}/sbom.spdx.json" \
  --quiet
test -s "${temporary_directory}/sbom.spdx.json"

trivy image \
  --format json \
  --list-all-pkgs \
  --output "${temporary_directory}/image-scan.json" \
  --exit-code 0 \
  --quiet \
  --severity HIGH,CRITICAL \
  "${image}"

python3 "${repository_root}/ops/scaleway/check-image-scan.py" "${temporary_directory}/image-scan.json"
