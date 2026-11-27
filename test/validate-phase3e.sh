#!/usr/bin/env bash
# Phase 3E Gate 6 consolidated runtime validation runner.
set -euo pipefail
PROJ="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJ"

echo "=== Phase 3A-3D regressions ==="
./test/validate-native-tool-hook.sh
./test/validate-correlator-runtime.sh
./test/validate-usage-ledger.sh
./test/validate-usage-probe.sh
./test/validate-phase3d-gate1.sh
./test/validate-phase3d.sh

echo "=== Phase 3E runtime gates ==="
./test/validate-phase3e-mcp.sh
./test/validate-phase3e-multi.sh
./test/validate-phase3e-codemode.sh
./test/validate-phase3e-subagent.sh

echo "PHASE3E_CONSOLIDATED_RUNTIME_PASS"
