#!/usr/bin/env bash
# 接口冒烟：临时库、随机端口，跑完清理
set -euo pipefail
cd "$(dirname "$0")/.."
node --disable-warning=ExperimentalWarning scripts/smoke.mjs
