#!/usr/bin/env bash
# 本机运行：bash run.sh；局域网访问：bash run.sh lan
set -euo pipefail
cd "$(dirname "$0")"
if [ "${1:-}" = "lan" ]; then export HOST=0.0.0.0; fi
exec node --disable-warning=ExperimentalWarning server.js
