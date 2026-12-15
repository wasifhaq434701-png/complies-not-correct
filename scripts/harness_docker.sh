#!/bin/bash
# Run the harness on the Mac: model served on the host (e.g. mlx_lm.server :8080), compiles in Docker.
#   scripts/harness_docker.sh --tasks work/x.jsonl --out runs/NAME --backend openai --model M \
#       --base-url http://host.docker.internal:8080/v1
exec "$(dirname "$0")/indocker.sh" python3 -m harness.run "$@"
