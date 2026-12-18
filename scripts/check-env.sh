#!/usr/bin/env bash
# LumaFlow Linux 环境自检：只读检测，不修改系统，也不安装任何东西。
# 用法: ./scripts/check-env.sh [--json]
# 退出码: 0 = 核心(CLI/核心库)环境齐备; 1 = 核心缺失; 2 = 参数错误。
# 桌面端/音频分析/串口的缺失单独标注，不影响核心退出码。

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
JSON=0
case "${1:-}" in
  "" ) ;;
  --json|-j ) JSON=1 ;;
  -h|--help )
    echo "用法: $0 [--json]"
    echo "  --json   以 JSON 输出检测结果，便于脚本消费"
    exit 0 ;;
  * ) echo "未知参数: $1" >&2; exit 2 ;;
esac

# ---- 结果收集 -------------------------------------------------------------
# 每条: name|status|detail|scope   status = ok|warn|missing
RESULTS=()
add() { RESULTS+=("$1|$2|$3|$4"); }

have_cmd() { command -v "$1" >/dev/null 2>&1; }

# 命令解析策略: 先按环境变量 PATH 查找；找不到再按常见安装目录回退。
# 结果回填到全局变量 REPLY，调用方无需依赖 PATH 是否已配置。
COMMON_DIRS=(
  "${HOME:-}/.cargo/bin"
  /usr/local/cargo/bin
  /opt/rust/bin
  /usr/local/bin
  /usr/bin
  /bin
  /opt/homebrew/bin
  /usr/local/opt/ffmpeg/bin
)
# 版本管理器目录：尊重环境变量，未设置时回退到默认位置。
VM_DIRS=(
  "${NVM_DIR:-${HOME:-}/.nvm}/versions/node"
  "${FNM_DIR:-${HOME:-}/.local/share/fnm}/node-versions"
)

resolve_cmd() { # cmd -> 绝对路径回填 REPLY
  local cmd="$1" d base
  if have_cmd "$cmd"; then REPLY="$(command -v "$cmd")"; return 0; fi
  for d in "${COMMON_DIRS[@]}" "${VM_DIRS[@]}"; do
    if [ -x "$d/$cmd" ]; then REPLY="$d/$cmd"; return 0; fi
  done
  # 版本管理器: nvm / fnm 安装的 node（支持自定义 NVM_DIR/FNM_DIR）
  for base in "${VM_DIRS[@]}"; do
    [ -d "$base" ] || continue
    for d in "$base"/*/bin; do
      if [ -x "$d/$cmd" ]; then REPLY="$d/$cmd"; return 0; fi
    done
  done
  return 1
}

# 用解析到的绝对路径执行命令，并把所在目录临时加入 PATH，
# 使 npm 这类依赖同目录解释器的脚本也能在 PATH 未配置时运行。
run_at() { local resolved="$1"; shift; PATH="$(dirname "$resolved"):${PATH}" "$resolved" "$@"; }

check_cmd() { # name, cmd, scope, hint-on-missing
  local name="$1" cmd="$2" scope="$3" hint="$4" ver="" resolved=""
  if resolve_cmd "$cmd"; then resolved="$REPLY"; fi
  if [ -n "$resolved" ]; then
    case "$cmd" in
      rustc|cargo) ver="$(run_at "$resolved" --version 2>/dev/null | head -n1)" ;;
      node|npm)    ver="$(run_at "$resolved" --version 2>/dev/null)" ;;
      ffmpeg|ffprobe) ver="$(run_at "$resolved" -version 2>/dev/null | head -n1 | cut -d' ' -f1-3)" ;;
      pkg-config)  ver="$(run_at "$resolved" --version 2>/dev/null)" ;;
      *)           ver="found" ;;
    esac
    if ! have_cmd "$cmd"; then
      ver="$ver (位于 $resolved；未加入 PATH，构建脚本会自动回退查找)"
    fi
    add "$name" ok "$ver" "$scope"
  else
    add "$name" missing "$hint" "$scope"
  fi
}

check_pkg() { # name, pkg-config module, scope, hint
  local name="$1" mod="$2" scope="$3" hint="$4" pc=""
  if ! resolve_cmd pkg-config; then
    add "$name" missing "pkg-config 未安装，无法检测 $mod；$hint" "$scope"
  elif run_at "$REPLY" --exists "$mod" 2>/dev/null; then
    add "$name" ok "$(run_at "$REPLY" --modversion "$mod" 2>/dev/null)" "$scope"
  else
    add "$name" missing "$hint" "$scope"
  fi
}

check_dir() { # name, path, scope, hint
  local name="$1" path="$2" scope="$3" hint="$4"
  if [ -d "$path" ]; then
    add "$name" ok "$path" "$scope"
  else
    add "$name" missing "$hint" "$scope"
  fi
}

# ---- 核心: Rust 工具链 ----------------------------------------------------
check_cmd "Rust cargo"    cargo core  "安装 Rust: https://rustup.rs (stable 工具链)"
check_cmd "Rust rustc"    rustc core  "安装 Rust: https://rustup.rs (stable 工具链)"

# ---- 桌面端: Node / npm / 前端依赖 -----------------------------------------
check_cmd "Node.js"       node   studio "安装 Node.js LTS: https://nodejs.org"
check_cmd "npm"           npm    studio "npm 随 Node.js 一并安装"
check_dir "前端依赖"      "$ROOT/apps/studio/node_modules" studio \
  "在 apps/studio 运行: npm ci"

# ---- 桌面端: Tauri v2 Linux 系统库 -----------------------------------------
# Tauri v2 + WebKit2GTK 4.1；serialport 需要 libudev。
if [ "$(uname -s 2>/dev/null)" = "Linux" ]; then
  check_cmd "pkg-config" pkg-config studio "安装 pkg-config (发行版包名 pkg-config)"
  check_pkg "WebKit2GTK 4.1"   "webkit2gtk-4.1"          studio "安装 libwebkit2gtk-4.1-dev (Debian/Ubuntu) 或 webkit2gtk4.1-devel (Fedora)"
  check_pkg "JavaScriptCore"   "javascriptcoregtk-4.1"  studio "随 WebKit2GTK 4.1 提供"
  check_pkg "libsoup 3.0"      "libsoup-3.0"             studio "安装 libsoup-3.0-dev (Debian/Ubuntu) 或 libsoup3-devel (Fedora)"
  check_pkg "GTK 3"            "gtk+-3.0"                studio "安装 libgtk-3-dev (Debian/Ubuntu) 或 gtk3-devel (Fedora)"
  check_pkg "AppIndicator 3"   "ayatana-appindicator3-0.1" studio "安装 libayatana-appindicator3-dev (Debian/Ubuntu)；若发行版用 appindicator3-0.1 亦可"
  check_pkg "librsvg 2.0"      "librsvg-2.0"             studio "安装 librsvg2-dev (Debian/Ubuntu) 或 librsvg2-devel (Fedora)"
  check_pkg "libudev"          "libudev"                 studio "安装 libudev-dev (Debian/Ubuntu) 或 systemd-devel (Fedora)；串口功能必需"
fi

# ---- 可选: 音频分析 --------------------------------------------------------
check_cmd "ffmpeg"  ffmpeg  optional "音频结构分析/波形需要；安装 ffmpeg 并加入 PATH"
check_cmd "ffprobe" ffprobe optional "音频结构分析/校拍需要；随 ffmpeg 提供"

# ---- 可选: 串口权限 --------------------------------------------------------
if [ "$(uname -s 2>/dev/null)" = "Linux" ] && [ -d /dev ]; then
  if id -nG "$(id -un)" 2>/dev/null | tr ' ' '\n' | grep -qx dialout; then
    add "串口 dialout 组" ok "用户已在 dialout 组" optional
  else
    add "串口 dialout 组" warn "当前用户不在 dialout 组，实机串口可能无权限；按发行版将用户加入 dialout 并重新登录" optional
  fi
fi

# ---- 输出 ------------------------------------------------------------------
json_escape() { # 转义 \ " 与控制字符，适配 JSON 字符串
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\t'/\\t}"
  printf '%s' "$s"
}

if [ "$JSON" -eq 1 ]; then
  core_missing=0
  for row in "${RESULTS[@]}"; do
    IFS='|' read -r name status detail scope <<<"$row"
    [ "$scope" = "core" ] && [ "$status" = "missing" ] && core_missing=$((core_missing+1))
  done
  printf '{"ok":%s,"core_missing":%d,"checks":[' \
    "$([ "$core_missing" -eq 0 ] && echo true || echo false)" "$core_missing"
  first=1
  for row in "${RESULTS[@]}"; do
    IFS='|' read -r name status detail scope <<<"$row"
    [ "$first" -eq 0 ] && printf ','
    first=0
    printf '{"name":"%s","status":"%s","scope":"%s","detail":"%s"}' \
      "$(json_escape "$name")" "$status" "$scope" "$(json_escape "$detail")"
  done
  printf ']}\n'
  [ "$core_missing" -eq 0 ] && exit 0 || exit 1
fi

# 人类可读输出
cyan="" green="" yellow="" red="" bold="" reset=""
if [ -t 1 ]; then
  cyan=$'\033[36m'; green=$'\033[32m'; yellow=$'\033[33m'
  red=$'\033[31m'; bold=$'\033[1m'; reset=$'\033[0m'
fi
label_of() {
  case "$1" in
    core)     echo "核心" ;;
    studio)   echo "桌面" ;;
    optional) echo "可选" ;;
    *)        echo "$1" ;;
  esac
}

echo -e "${bold}LumaFlow Linux 环境自检${reset}  (${ROOT})"
echo
printf '%-22s %-8s %-6s %s\n' "项目" "状态" "范围" "详情 / 提示"
printf '%-22s %-8s %-6s %s\n' "--------------------" "--------" "------" "--------------------------------"
core_missing=0
scope_issue=0
for row in "${RESULTS[@]}"; do
  IFS='|' read -r name status detail scope <<<"$row"
  case "$status" in
    ok)      mark="${green}OK${reset}";;
    warn)    mark="${yellow}注意${reset}";;
    missing) mark="${red}缺失${reset}";;
  esac
  printf '%-22s %-8b %-6s %s\n' "$name" "$mark" "$(label_of "$scope")" "$detail"
  if [ "$scope" = "core" ] && [ "$status" = "missing" ]; then core_missing=$((core_missing+1)); fi
  if [ "$status" != "ok" ]; then scope_issue=1; fi
done

echo
if [ "$core_missing" -eq 0 ]; then
  echo -e "${green}核心环境齐备${reset}: 可以运行 lumaflow CLI 与工作区测试。"
else
  echo -e "${red}核心缺失 $core_missing 项${reset}: 请先安装 Rust 工具链再构建 CLI。"
fi
if [ "$scope_issue" -eq 1 ]; then
  echo -e "${yellow}桌面/可选项目有缺失${reset}: 见上表提示；仅构建 CLI 可忽略，构建 Studio 需补全「桌面」项。"
fi
echo
echo "发行版系统库一键安装参考 (构建 Studio 前):"
echo "  Debian/Ubuntu: sudo apt install -y pkg-config libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libudev-dev"
echo "  Fedora:        sudo dnf install -y pkg-config webkit2gtk4.1-devel libayatana-appindicator3-devel librsvg2-devel systemd-devel"
echo "  Arch:          sudo pacman -S --needed pkgconf webkit2gtk-4.1 libayatana-appindicator librsvg libudev"
echo "串口实机: 将用户加入 dialout (Debian/Ubuntu: sudo usermod -aG dialout \$USER) 后重新登录。"

[ "$core_missing" -eq 0 ] && exit 0 || exit 1
