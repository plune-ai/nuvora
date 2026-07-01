#!/usr/bin/env bash
# Upsert every label from .github/labels.yml into the repo (create or recolor).
# Usage: bash .github/sync-labels.sh [owner/repo]
# Requires: gh (authenticated with repo push access), python3.
set -euo pipefail

repo="${1:-plune-ai/nuvora}"
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Pick a real Python 3 (skip the Windows Store stub, which exits non-zero).
py=""
for c in python3 python; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info[0]==3 else 1)' >/dev/null 2>&1; then
    py="$c"; break
  fi
done
[ -n "$py" ] || { echo "python3 not found" >&2; exit 1; }

"$py" - "$dir/labels.yml" <<'PY' | while IFS=$'\t' read -r name color desc; do
import sys, re
name = color = desc = None
def emit():
    if name is not None:
        print(f"{name}\t{color}\t{desc or ''}")
for line in open(sys.argv[1], encoding="utf-8"):
    m = re.match(r'-\s+name:\s*(.+)', line)
    if m:
        emit(); name, color, desc = m.group(1).strip(), '', ''
        continue
    m = re.match(r'\s+color:\s*"?([0-9a-fA-F]{6})"?', line)
    if m: color = m.group(1)
    m = re.match(r'\s+description:\s*"?(.*?)"?\s*$', line)
    if m: desc = m.group(1)
emit()
PY
  gh label create "$name" --repo "$repo" --color "$color" --description "$desc" --force >/dev/null
  echo "synced: $name (#$color)"
done
