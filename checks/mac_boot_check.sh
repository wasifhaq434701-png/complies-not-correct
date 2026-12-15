#!/bin/bash
# Mac compute check (milestone 1): in Docker, cross-build an x86_64 kernel with KASAN, build e1000 as a
# module, and boot it in QEMU (TCG) with an emulated e1000 NIC. Prints RESULT lines.
# Run from the host:  checks/mac_boot_check.sh <tag>      (e.g. v7.2)
set -euo pipefail
TAG=${1:?tag}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
docker volume create mgrip-trees >/dev/null
docker volume create mgrip-ccache >/dev/null
exec docker run --rm -v "$ROOT/linux/src:/repo:ro" -v "$ROOT/checks:/checks:ro" \
  -v mgrip-trees:/trees -v mgrip-ccache:/ccache -e TAG="$TAG" mgrip-ladder bash /checks/mac_boot_inner.sh
