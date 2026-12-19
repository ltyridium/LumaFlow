#!/usr/bin/env bash
# Only the core toolchain determines the exit status. Studio and audio are optional.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
source scripts/studio-path.sh

case "$*" in
  '') json=false ;;
  --json|-j) json=true ;;
  -h|--help) echo '用法: ./scripts/check-env.sh [--json]'; exit 0 ;;
  *) echo '用法: ./scripts/check-env.sh [--json]' >&2; exit 2 ;;
esac

missing=0
rows=()
report() {
  local scope=$1 name=$2 status=$3 detail=${4%%$'\n'*}
  if [[ $scope == core && $status == missing ]]; then ((missing+=1)); fi
  if "$json"; then
    # Only detail contains command output. Names, scopes and statuses are literals.
    detail=${detail//[[:cntrl:]]/ }
    detail=${detail//\\/\\\\}
    detail=${detail//\"/\\\"}
    rows+=("{\"name\":\"$name\",\"status\":\"$status\",\"scope\":\"$scope\",\"detail\":\"$detail\"}")
  else
    printf '%-9s %-8s %-22s %s\n' "$scope" "$status" "$name" "$detail"
  fi
}

check() {
  local scope=$1 name=$2 hint=$3 version
  shift 3
  if version=$("$@" 2>/dev/null) && [[ -n $version ]]; then
    report "$scope" "$name" ok "$version"
  else
    report "$scope" "$name" missing "$hint"
  fi
}

check core 'Rust cargo' '请检查 Rust stable 工具链' cargo --version
check core 'Rust rustc' '请检查 Rust stable 工具链' rustc --version
check studio Node.js '请安装 Node.js LTS' node --version
check studio npm '请安装 npm' npm --version
if [[ -x apps/studio/node_modules/.bin/tauri ]]; then
  report studio 前端依赖 ok 'apps/studio/node_modules'
else
  report studio 前端依赖 missing '首次构建时自动运行 npm ci'
fi

check studio pkg-config '请安装 pkg-config' pkg-config --version
for lib in webkit2gtk-4.1 gtk+-3.0 librsvg-2.0 libudev; do
  check studio "$lib" '请安装对应的开发包' pkg-config --modversion "$lib"
done
check optional ffmpeg '音频分析需要 FFmpeg' ffmpeg -version
check optional ffprobe '音频分析需要 FFprobe' ffprobe -version
if [[ " $(id -nG) " =~ " "(dialout|uucp)" " ]]; then
  report optional 串口 ok '当前会话属于 dialout 或 uucp 组'
else
  report optional 串口 warn '请确认当前用户有设备读写权限'
fi

if "$json"; then
  ok=true
  if ((missing)); then ok=false; fi
  IFS=,
  printf '{"ok":%s,"core_missing":%d,"checks":[%s]}\n' "$ok" "$missing" "${rows[*]}"
else
  echo '安装说明见 apps/studio/README.md。退出状态只反映核心 Rust 工具链。'
fi
((missing == 0))
