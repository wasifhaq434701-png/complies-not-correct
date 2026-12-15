#!/bin/bash
# Build the folder to upload as the private Kaggle Dataset "mgrip-harness": harness code + task list.
#   kaggle/make_dataset.sh <tasks.jsonl>   -> work/kaggle_dataset/  (upload this folder on kaggle.com)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd); D=$ROOT/work/kaggle_dataset
rm -rf "$D" && mkdir -p "$D"
cp -r "$ROOT/harness" "$D/" && rm -rf "$D/harness/__pycache__"
cp "$1" "$D/tasks.jsonl"
echo "ready: $D ($(wc -l < "$D/tasks.jsonl") tasks)"
