#!/bin/bash
# Unattended model runs on the Mac: for each model, serve it with mlx_lm.server, run the harness in chunks of
# CHUNK tasks (a crash loses one chunk; reruns skip finished chunks), merge, then climb the ladder.
#   scripts/overnight.sh <tasks.jsonl> ["name model [extra harness args]" ...]      log: work/overnight.log
#   (no model specs: the Qwen2.5-Coder 7B + 14B defaults; SERVER_ARGS: extra mlx_lm.server flags)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd); cd "$ROOT"
TASKS=$1; CHUNK=${CHUNK:-10}; PORT=8080
MODELS=("qwen25c-7b mlx-community/Qwen2.5-Coder-7B-Instruct-4bit"
        "qwen25c-14b mlx-community/Qwen2.5-Coder-14B-Instruct-4bit")
[ $# -gt 1 ] && MODELS=("${@:2}")
caffeinate -dims -w $$ &   # keep the Mac awake while this runs (lid must stay open)
log() { echo "[$(date '+%F %T')] $*"; }

serve() {  # (re)start the server for $1 unless it is already answering
  curl -s -m 5 localhost:$PORT/v1/models | grep -q "$1" && return 0
  pkill -f mlx_lm.server; sleep 3
  HF_HUB_OFFLINE=1 nohup .venv/bin/mlx_lm.server --model "$1" --port $PORT ${SERVER_ARGS:-} > work/mlx_server.log 2>&1 &
  for _ in $(seq 120); do curl -s -m 5 localhost:$PORT/v1/models >/dev/null && return 0; sleep 5; done
  log "server for $1 did not come up"; return 1
}

split -l "$CHUNK" -d -a 2 "$TASKS" work/overnight_chunk_
ladder_pids=()
for spec in "${MODELS[@]}"; do
  read -r NAME MODEL EXTRA <<< "$spec"; RUN=runs/mac-$NAME
  for _ in 1 2 3; do .venv/bin/hf download "$MODEL" >> work/overnight_dl.log 2>&1 && break; sleep 60; done
  REV=$(cat ~/.cache/huggingface/hub/models--${MODEL//\//--}/refs/main)
  log "model $MODEL rev $REV -> $RUN"
  mkdir -p "$RUN/parts"
  for c in work/overnight_chunk_*; do
    P=$RUN/parts/$(basename "$c"); [ -s "$P/results.jsonl" ] && continue
    for try in 1 2; do
      serve "$MODEL" || continue
      log "$NAME $(basename "$c") try $try"
      scripts/harness_docker.sh --tasks "$c" --out "$P" --backend openai --model "$MODEL" --revision "$REV" \
        --base-url http://host.docker.internal:$PORT/v1 --rounds 3 $EXTRA >> work/overnight_harness.log 2>&1 && break
      log "$NAME $(basename "$c") failed (try $try)"
      pkill -f mlx_lm.server; sleep 3  # a server whose generation thread died still answers /v1/models
    done
  done
  cat "$RUN"/parts/*/results.jsonl > "$RUN/results.jsonl"
  cp "$(ls -d "$RUN"/parts/*/ | head -1)meta.json" "$RUN/meta.json"
  log "$NAME harness done: $(wc -l < "$RUN/results.jsonl") results"
  # Ladder on its own tree (TREE=l) so the next model's harness runs alongside it.
  (TREE=l scripts/indocker.sh python3 scripts/run_ladder.py "$RUN" "$TASKS" > "$RUN/ladder.log" 2>&1;
   log "$NAME ladder done: $(tail -2 "$RUN/ladder.log" | head -1)") &
  ladder_pids+=($!)
done
pkill -f mlx_lm.server
wait "${ladder_pids[@]}"
log "ALL DONE"
