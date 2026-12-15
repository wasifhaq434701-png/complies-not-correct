#!/bin/bash
# Host wrapper: scripts/compile_check.sh <tasks.jsonl> <out.jsonl>  (paths inside the project folder)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
exec docker run --rm -v "$ROOT/linux/src:/repo:ro" -v "$ROOT:/proj" -v mgrip-trees:/trees -v mgrip-ccache:/ccache \
  -w /proj mgrip-ladder python3 /proj/scripts/compile_check.py "$1" "$2"
