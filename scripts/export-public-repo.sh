#!/usr/bin/env bash
# Export a clean, source-only snapshot of this repository for GitHub.
# - Uses committed HEAD only (never uncommitted files from other sessions).
# - Drops all extracted game assets / caches / build output; data/ becomes empty placeholders + docs.
# Usage: scripts/export-public-repo.sh <empty-or-new-target-dir>
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-}"
if [ -z "$OUT" ]; then
  echo "Usage: scripts/export-public-repo.sh <target-dir>" >&2
  exit 1
fi
if [ -e "$OUT/.git" ]; then
  # Refresh an existing public clone/working tree (keeps its .git history and remote).
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  "$0" "$TMP/export" >/dev/null
  rsync -a --delete --exclude='.git/' "$TMP/export/" "$OUT/"
  echo "Updated source-only working tree in existing repo: $OUT (commit & push to publish)"
  exit 0
fi
mkdir -p "$OUT"

# Tracked files at HEAD only: excludes .env, node_modules, build output, extracted data, untracked scratch files.
git -C "$REPO" archive HEAD | tar -x -C "$OUT"

# Remove non-source leftovers tracked in the private repo (old icon backups, pack registry, extracted data).
rm -rf "$OUT/data/packs" "$OUT/data/sounds" "$OUT/data/music" "$OUT/data/cache" "$OUT/data/saves"
mkdir -p "$OUT/data/packs" "$OUT/data/sounds" "$OUT/data/music" "$OUT/data/cache" "$OUT/data/saves"

# Empty asset placeholders + export instructions (which mods to install, how to extract).
cp "$REPO/docs/asset-export.md" "$OUT/data/README.md"
for d in packs sounds music cache saves; do : > "$OUT/data/$d/.gitkeep"; done

# Internal-only developer notes are not part of the public snapshot.
rm -f "$OUT/docs/dsh-subagent.md"

# Redact deployment-specific identifiers from the public copy of AGENTS.md (keep the generic runbook).
python3 - "$OUT/AGENTS.md" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
s = p.read_text(encoding='utf-8')
for a, b in [
    ('5ccfdedf691749208e093065ed873040', '<instance-uuid>'),
    ('e7bf473a22294bea861a70449d28d27f', '<daemon-id>'),
    ('root@huyil.cn', 'root@<your-server>'),
]:
    s = s.replace(a, b)
p.write_text(s, encoding='utf-8')
PY

# Public .gitignore: keep only the placeholders tracked, ignore everything users extract into data/.
python3 - "$OUT/.gitignore" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
lines = p.read_text(encoding='utf-8').splitlines()
drop = {
    'data/cache/', 'data/saves/', 'data/packs/*/assets/', 'data/packs/*/source/', 'data/packs/*/meta/',
    'data/packs/*/index/', '/data/packs/webmodpacks/', 'data/sounds/', 'data/music/',
}
out = [l for l in lines if l not in drop]
out += [
    '',
    '# Public source repo: game assets are NOT included; only empty placeholders + export docs are tracked.',
    '/data/packs/*',
    '!/data/packs/.gitkeep',
    '/data/sounds/*',
    '!/data/sounds/.gitkeep',
    '/data/music/*',
    '!/data/music/.gitkeep',
    '/data/cache/*',
    '!/data/cache/.gitkeep',
    '/data/saves/*',
    '!/data/saves/.gitkeep',
]
p.write_text('\n'.join(out) + '\n', encoding='utf-8')
PY

echo "Exported source-only snapshot to: $OUT"
echo "Next steps:"
echo "  cd \"$OUT\" && git init -b main && git add -A && git commit -m \"Initial public source snapshot\""
echo "  git remote add origin git@github.com:<your-account>/MC-WebServer.git && git push -u origin main"
