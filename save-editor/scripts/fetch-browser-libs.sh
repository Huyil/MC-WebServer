#!/usr/bin/env bash
# 无 root 环境下把 headless Chromium 需要的共享库与 CJK 字体下载到 .cache/。
# 仅用于本地 UI 验收（scripts/ui-check.mjs），不参与运行时。
set -euo pipefail
cd "$(dirname "$0")/.."
PREFIX="$PWD/.cache"
mkdir -p "$PREFIX" /tmp/save-editor-debs
cd /tmp/save-editor-debs

NEEDED=(libnss3 libnspr4 libasound2t64 fonts-noto-cjk)
for pkg in "${NEEDED[@]}"; do
  if ! ls "${pkg}"*.deb >/dev/null 2>&1; then
    apt-get download "$pkg"
  fi
done

mkdir -p "$PREFIX/chromium-libs" "$PREFIX/fonts"
for f in libnss3*.deb libnspr4*.deb libasound2t64*.deb; do dpkg -x "$f" "$PREFIX/chromium-libs"; done
for f in fonts-noto-cjk*.deb; do dpkg -x "$f" "$PREFIX/fonts"; done

cat > "$PREFIX/fonts.conf" <<XML
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>$PREFIX/fonts/usr/share/fonts</dir>
  <cachedir>$PREFIX/fontconfig-cache</cachedir>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
</fontconfig>
XML

mkdir -p "$PREFIX/fontconfig-cache"
echo "已准备：$PREFIX/chromium-libs 与 $PREFIX/fonts.conf"
echo "现在可以运行：node scripts/ui-check.mjs"
