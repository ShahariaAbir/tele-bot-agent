#!/usr/bin/env bash
set -euo pipefail
SOURCE="$(cd "$(dirname "$0")" && pwd)/root_broker.py"
TARGET="/usr/local/libexec/insforge-agent-root-broker.py"
if [[ "$(id -u)" -eq 0 ]]; then
  install -d -o root -g root -m 0755 /usr/local/libexec
  install -o root -g root -m 0755 "$SOURCE" "$TARGET"
else
  command -v sudo >/dev/null 2>&1 || { echo 'sudo is unavailable'; exit 2; }
  sudo -n install -d -o root -g root -m 0755 /usr/local/libexec
  sudo -n install -o root -g root -m 0755 "$SOURCE" "$TARGET"
fi
printf 'Installed root-owned broker: %s\n' "$TARGET"
