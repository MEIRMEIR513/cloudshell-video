#!/usr/bin/env bash
# Foreground run (local testing / manual start).
# In Azure Cloud Shell prefer restart.sh (background + Web Preview steps).
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"
mkdir -p "$HOME/Videos"
if [ -d "$HOME/clouddrive" ]; then mkdir -p "$HOME/clouddrive/Videos"; fi
echo "Starting CloudShell Video on port ${PORT:-8099}..."
echo "In Cloud Shell: Web Preview > Configure > port ${PORT:-8099} > Open and browse"
exec node server.js
