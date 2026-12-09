#!/usr/bin/env bash
set -euo pipefail

if (( $# > 1 )); then
    echo "Usage: $0 [flight.BIN]" >&2
    exit 2
fi

# Resolve optional input before changing to the repository root.
if (( $# == 1 )); then
    if [[ ! -f "$1" || ! -r "$1" ]]; then
        echo "Cannot read flight log: $1" >&2
        exit 2
    fi
    set -- "$(realpath -- "$1")"
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

echo 'Building C++ CLI'
cmake -S . -B build
cmake --build build

echo 'Installing web dependencies and building the frontend'
npm --prefix web ci --prefer-offline
npm --prefix web run build

echo 'Checking the CLI and local API'
node scripts/smoke-test.mjs "$@"
