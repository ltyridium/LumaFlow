#!/usr/bin/env bash
# Build a native Ubuntu package without installing anything on the build host.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
source scripts/studio-path.sh
umask 022

arch=$(dpkg --print-architecture)
[[ $arch == amd64 ]] || { echo 'Expected an Ubuntu amd64 build host' >&2; exit 1; }
version=$(node -p "require('./apps/studio/src-tauri/tauri.conf.json').version")
# In Debian versions, a prerelease must sort before the corresponding final release.
deb_version="${version/-/\~}-1"
dpkg --validate-version "$deb_version"
desktop-file-validate scripts/linux/lumaflow-studio.desktop

export CARGO_TARGET_DIR="$PWD/target/linux"
export CARGO_PROFILE_RELEASE_STRIP=symbols
cargo build --locked --release -p lumaflow-cli
bin="$CARGO_TARGET_DIR/release"
[[ $("$bin/lumaflow" --version) == "lumaflow $version" ]] || { echo 'CLI and Studio versions differ' >&2; exit 1; }
npm --prefix apps/studio ci
npm --prefix apps/studio run build
cargo build --locked --release --manifest-path apps/studio/src-tauri/Cargo.toml --features tauri/custom-protocol

out="$PWD/target/distribution/$version"
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
pkg="$work/package"
data="$pkg/usr/share/lumaflow-studio"
install -Dm755 -t "$pkg/usr/bin" "$bin/lumaflow" "$bin/lumaflow-studio"
install -Dm644 scripts/linux/lumaflow-studio.desktop -t "$pkg/usr/share/applications"
install -Dm644 scripts/linux/lumaflow-studio.xml -t "$pkg/usr/share/mime/packages"
for size in 32x32 128x128; do
  install -Dm644 "apps/studio/src-tauri/icons/$size.png" "$pkg/usr/share/icons/hicolor/$size/apps/lumaflow-studio.png"
done
# Minimal Ubuntu images can omit /usr/share/doc except for copyright files.
install -Dm644 LICENSE "$pkg/usr/share/doc/lumaflow-studio/copyright"
install -Dm644 THIRD_PARTY_NOTICES.md -t "$data"
install -Dm644 LICENSES/LumaFlow-v1-GPL-3.0.txt -t "$data/LICENSES"
install -Dm644 examples/{demo_multisong,2025-liuguang-official-replay}.luma -t "$data/examples"
install -Dm644 skills/lumaflow/{README,SKILL}.md -t "$data/skills/lumaflow"
install -Dm644 skills/lumaflow/references/cli-and-schema.md -t "$data/skills/lumaflow/references"

# Resolve both binaries' actual runtime libraries against the build distribution.
cd "$work"
mkdir debian package/DEBIAN
echo 'Source: lumaflow-studio' > debian/control
libs=$(dpkg-shlibdeps -O package/usr/bin/lumaflow{,-studio})
cd package
cat > DEBIAN/control <<EOF
Package: lumaflow-studio
Version: $deb_version
Section: editors
Priority: optional
Architecture: $arch
Maintainer: LumaFlow contributors <77190895+ltyridium@users.noreply.github.com>
Homepage: https://github.com/ltyridium/LumaFlow
Depends: ${libs#shlibs:Depends=}, desktop-file-utils, shared-mime-info, xdg-utils
Suggests: ffmpeg, fonts-noto-cjk
Installed-Size: $(du -sk usr | cut -f1)
Description: LumaFlow lighting editor and command-line tools
 Edit and preview lighting shows, with serial and UDP output.
EOF

# dpkg handles package ownership but can overwrite unmanaged files. Check the
# exact payload (including broken symlinks) before unpacking, also on upgrades.
cat > DEBIAN/preinst <<'SCRIPT'
#!/bin/sh
set -eu
case "$1" in install|upgrade) ;; *) exit 0 ;; esac
while IFS= read -r path; do
  dest="${DPKG_ROOT:-}$path"
  [ -e "$dest" ] || [ -L "$dest" ] || continue
  if ! dpkg-query -L "$DPKG_MAINTSCRIPT_PACKAGE" 2>/dev/null | grep -Fxq "$path"; then
    echo "LumaFlow: refusing to overwrite $path" >&2
    exit 1
  fi
done <<'FILES'
SCRIPT
find usr -type f -printf '/%p\n' | LC_ALL=C sort >> DEBIAN/preinst
echo FILES >> DEBIAN/preinst
chmod 755 DEBIAN/preinst
find usr -type f -print0 | LC_ALL=C sort -z | xargs -0 md5sum > DEBIAN/md5sums

file="LumaFlow-Studio-$version-linux-$arch.deb"
dpkg-deb --root-owner-group --build . "$out/$file"
cd "$out"
sha256sum "$file" | tee "SHA256SUMS-linux-$arch.txt"
