#!/bin/bash
# Run a project Python command in the ladder image with its own tree (TREE=name keeps runs apart).
#   TREE=l scripts/indocker.sh python3 scripts/ladder_controls.py work/x.jsonl work/y.jsonl
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd); T=${TREE:-h}
exec docker run --rm -v "$ROOT/linux/src:/repo:ro" -v "$ROOT:/proj" -v mgrip-trees:/trees -v mgrip-ccache:/ccache \
  -e KSRC=/trees/$T-src -e KOUT=/trees/$T-build -e API_KEY -w /proj mgrip-ladder \
  sh -c 'git config --global --add safe.directory /repo && exec "$@"' _ "$@"
