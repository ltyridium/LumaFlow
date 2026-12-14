#!/usr/bin/env bash
# LumaFlow Linux 交互式安装器。
# 把已构建的 CLI / Studio 安装到选定位置，可选创建桌面菜单、快捷方式与 PATH。
# 默认全部为用户级、需逐项确认，不做静默 sudo；写入清单可用 uninstall 回滚。
# 用法: scripts/install.sh [--no-build] | scripts/install.sh uninstall [--all] | --help

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NO_BUILD=0
UNINSTALL_ALL=0
ACTION=install
while [ "$#" -gt 0 ]; do
  case "$1" in
    --no-build) NO_BUILD=1; shift ;;
    uninstall|-u) ACTION=uninstall; shift ;;
    --all) UNINSTALL_ALL=1; shift ;;
    -h|--help)
      cat <<'EOF'
用法: scripts/install.sh [命令] [选项]
  (无参数)          交互式安装
  uninstall, -u     按安装清单回滚（逐项确认）
    --all            卸载时不再逐项确认，一次完成
  --no-build        跳过构建检查，直接安装已有产物
  --help            显示本帮助
EOF
      exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

CLI_SRC="$ROOT/target/debug/lumaflow"
STUDIO_SRC="$ROOT/apps/studio/src-tauri/target/desktop/debug/lumaflow-studio"
ICON_SRC="$ROOT/apps/studio/src-tauri/icons/128x128.png"
MANIFEST="$HOME/.local/share/lumaflow/install-manifest"

bold="" green="" yellow="" red="" cyan="" reset=""
if [ -t 1 ]; then
  bold=$'\033[1m'; green=$'\033[32m'; yellow=$'\033[33m'
  red=$'\033[31m'; cyan=$'\033[36m'; reset=$'\033[0m'
fi
info() { echo -e "${cyan}$*${reset}"; }
ok()   { echo -e "${green}$*${reset}"; }
warn() { echo -e "${yellow}$*${reset}"; }
fail() { echo -e "${red}安装失败: $*${reset}" >&2; exit 1; }

ask_yn() { # question, default(y|n) -> return 0=yes
  local q="$1" d="${2:-n}" a
  printf '%s [%s]: ' "$q" "$d"
  IFS= read -r a || a=""
  [ -z "$a" ] && a="$d"
  case "$a" in [Yy]*) return 0 ;; *) return 1 ;; esac
}
ask_text() { # question, default -> REPLY
  local q="$1" d="${2:-}" a
  if [ -n "$d" ]; then printf '%s [%s]: ' "$q" "$d"; else printf '%s: ' "$q"; fi
  IFS= read -r a || a=""
  REPLY="${a:-$d}"
}
expand_path() { # ~ 展开 + 相对转绝对
  local p="$1"
  p="${p/#\~/$HOME}"
  case "$p" in /*) ;; *) p="$PWD/$p" ;; esac
  printf '%s' "$p"
}
path_has() { case ":${PATH}:" in *":$1:"*) return 0 ;; *) return 1 ;; esac; }

# 写文件时按 USE_SUDO 决定是否提权，所有提权都经过用户确认后的显式调用。
write_file() { local dst="$1"; if [ "$USE_SUDO" = 1 ]; then sudo tee "$dst" >/dev/null; else tee "$dst" >/dev/null; fi; }
install_bin() { local src="$1" dst="$2"; if [ "$USE_SUDO" = 1 ]; then sudo install -m 755 "$src" "$dst"; else install -m 755 "$src" "$dst"; fi; }
make_dir()    { local dir="$1"; if [ "$USE_SUDO" = 1 ]; then sudo mkdir -p "$dir"; else mkdir -p "$dir"; fi; }
rm_path()     { local p="$1"; if [ -L "$p" ] || [ -f "$p" ]; then if [ ! -w "$p" ] || [ "$USE_SUDO" = 1 ]; then sudo rm -f "$p" 2>/dev/null || rm -f "$p"; else rm -f "$p"; fi; fi; }
rm_dir_empty(){ local d="$1"; [ -d "$d" ] || return 0; if [ -z "$(ls -A "$d" 2>/dev/null)" ]; then rmdir "$d" 2>/dev/null && ok "已清理空目录 $d"; fi; }

# ---- 卸载 -----------------------------------------------------------------
do_uninstall() {
  [ -f "$MANIFEST" ] || fail "未找到安装清单 $MANIFEST，无法自动回滚"
  info "读取安装清单: $MANIFEST"
  local key value rc="" line="" tmp="" sudo_flag=0
  local files=() dirs=()
  while IFS='=' read -r key value; do
    case "$key" in
      BIN|DESKTOP|SHORTCUT|ICON) [ -n "$value" ] && files+=("$value") ;;
      DIR)   [ -n "$value" ] && dirs+=("$value") ;;
      RC)    rc="$value" ;;
      PATHLINE) line="$value" ;;
      SUDO)  sudo_flag="$value" ;;
    esac
  done < "$MANIFEST"
  USE_SUDO="$sudo_flag"
  if [ "$USE_SUDO" = 1 ] && [ "${EUID:-$(id -u)}" -ne 0 ]; then
    command -v sudo >/dev/null 2>&1 || fail "该安装需要 sudo 才能回滚，但未找到 sudo"
    info "验证 sudo 权限（可能需要输入密码）..."; sudo -v || fail "sudo 验证失败"
  fi

  echo "清单包含 ${#files[@]} 个文件、${#dirs[@]} 个目录，以及 shell 配置: ${rc:-无}"
  if [ "$UNINSTALL_ALL" -eq 0 ]; then
    ask_yn "确认按清单卸载全部组件？" n || { echo "已取消"; exit 0; }
  fi

  local f
  for f in "${files[@]}"; do
    if [ -L "$f" ] || [ -f "$f" ]; then
      rm_path "$f" && ok "已删除 $f" || warn "未能删除 $f"
    else
      warn "跳过（不存在）: $f"
    fi
  done
  if [ -n "$rc" ] && [ -n "$line" ] && [ -f "$rc" ]; then
    tmp="$(mktemp)"
    grep -F -v -- "$line" "$rc" > "$tmp" || true
    if cmp -s "$tmp" "$rc"; then
      rm -f "$tmp"
      warn "PATH 行未从 $rc 移除（可能已手动删除）"
    else
      cp -p "$rc" "$rc.lumaflow.bak" 2>/dev/null || true
      cat "$tmp" > "$rc" && rm -f "$tmp"
      ok "已移除 $rc 中的 PATH 配置（原文件备份为 $rc.lumaflow.bak）"
    fi
  fi
  # 清理确实为空的安装目录（不删除含其他内容的用户目录）
  local d
  for d in "${dirs[@]}"; do rm_dir_empty "$d"; done
  rm -f "$MANIFEST"
  ok "卸载完成。如菜单仍显示图标，可运行 update-desktop-database 刷新。"
}

# ---- 安装 -----------------------------------------------------------------
echo -e "${bold}LumaFlow Linux 交互安装器${reset}"

if [ "$ACTION" = uninstall ]; then do_uninstall; exit 0; fi

# 1) 产物检查
if [ "$NO_BUILD" -eq 0 ]; then
  missing=0
  [ -f "$CLI_SRC" ] || missing=1
  [ -f "$STUDIO_SRC" ] || missing=1
  if [ "$missing" -eq 1 ]; then
    warn "未找到构建产物，需先构建。"
    if ask_yn "现在运行构建？" y; then
      "$ROOT/Studio.sh" build || fail "构建失败，安装中止"
    else
      fail "缺少构建产物；可先运行 ./Studio.sh build 或用 --no-build 跳过检查"
    fi
  fi
fi

# 2) 选择安装位置
echo
info "① 选择安装位置（二进制安装目录）"
echo "  1) ~/.local/bin              用户级，无需管理员权限（推荐）"
echo "  2) /usr/local/bin            系统全局，可能需要 sudo"
echo "  3) ~/.local/opt/lumaflow/bin 用户级独立目录"
echo "  4) /opt/lumaflow/bin         系统级独立目录，可能需要 sudo"
echo "  5) 手动输入路径"
ask_text "请选择 [1-5]" 1
choice="$REPLY"
case "$choice" in
  1) BIN_DIR="$HOME/.local/bin";          DATA_DIR="$HOME/.local/share/lumaflow" ;;
  2) BIN_DIR="/usr/local/bin";            DATA_DIR="/usr/local/share/lumaflow" ;;
  3) BIN_DIR="$HOME/.local/opt/lumaflow/bin"; DATA_DIR="$HOME/.local/opt/lumaflow/share" ;;
  4) BIN_DIR="/opt/lumaflow/bin";         DATA_DIR="/opt/lumaflow/share" ;;
  5) ask_text "输入二进制安装目录（绝对路径）" ""
     [ -n "$REPLY" ] || fail "路径不能为空"
     BIN_DIR="$(expand_path "$REPLY")"
     ask_text "输入数据/图标目录" "$(dirname "$BIN_DIR")/share/lumaflow"
     DATA_DIR="$(expand_path "$REPLY")" ;;
  *) fail "无效选择: $choice" ;;
esac
ICON_DST="$DATA_DIR/icons/lumaflow.png"
DESKTOP_DST="" SHORTCUT_DST=""

# 3) 是否需要 sudo
USE_SUDO=0
probe="$BIN_DIR/.lumaflow-write-test"
if [ -d "$BIN_DIR" ] && [ -w "$BIN_DIR" ]; then
  : # 可写
elif [ -e "$BIN_DIR" ] && [ ! -w "$BIN_DIR" ]; then
  warn "目录 $BIN_DIR 不可写"
  ask_yn "使用 sudo 写入该目录？" n && USE_SUDO=1 || fail "无写入权限，请更换位置"
elif [ -d "$(dirname "$BIN_DIR")" ] && [ -w "$(dirname "$BIN_DIR")" ]; then
  : # 父目录可写，可直接创建
else
  warn "需要创建 $BIN_DIR，当前权限不足"
  ask_yn "使用 sudo 创建并写入？" n && USE_SUDO=1 || fail "无写入权限，请更换位置"
fi
if [ "$USE_SUDO" -eq 1 ]; then
  command -v sudo >/dev/null 2>&1 || fail "未找到 sudo"
  info "验证 sudo 权限（可能需要输入密码）..."
  sudo -v || fail "sudo 验证失败"
fi

# 4) 菜单 / 快捷方式 / 环境变量
echo
info "② 可选组件"
if ask_yn "创建桌面菜单项（应用启动器中显示）？" y; then
  if [ "$USE_SUDO" -eq 1 ]; then APPS_DIR="/usr/share/applications"; else APPS_DIR="$HOME/.local/share/applications"; fi
  DESKTOP_DST="$APPS_DIR/lumaflow-studio.desktop"
fi
if ask_yn "创建桌面快捷方式（当前用户桌面）？" n; then
  DESK="$( { xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop"; } )"
  [ -d "$DESK" ] || { mkdir -p "$DESK" 2>/dev/null || warn "无法创建桌面目录 $DESK，跳过快捷方式"; DESK=""; }
  if [ -n "$DESK" ]; then SHORTCUT_DST="$DESK/lumaflow-studio.desktop"; fi
fi
ADD_PATH=0
if path_has "$BIN_DIR"; then
  ok "$BIN_DIR 已在 PATH 中，无需修改环境变量"
else
  if ask_yn "把 $BIN_DIR 加入 PATH（写入当前用户 shell 配置）？" y; then ADD_PATH=1; fi
fi

# 5) 摘要与最终确认
echo
echo -e "${bold}安装计划${reset}"
echo "  二进制目录 : $BIN_DIR"
echo "  数据/图标  : $DATA_DIR"
echo "     lumaflow          → $BIN_DIR/lumaflow"
echo "     lumaflow-studio   → $BIN_DIR/lumaflow-studio"
echo "  桌面菜单   : ${DESKTOP_DST:-不创建}"
echo "  桌面快捷   : ${SHORTCUT_DST:-不创建}"
echo "  写入 PATH  : $([ "$ADD_PATH" -eq 1 ] && echo 是 || echo 否)"
echo "  提权(sudo) : $([ "$USE_SUDO" -eq 1 ] && echo 是 || echo 否)"
echo
ask_yn "确认按以上计划安装？" y || { echo "已取消"; exit 0; }

# 6) 执行安装
make_dir "$BIN_DIR" || fail "无法创建 $BIN_DIR"
make_dir "$DATA_DIR/icons" || fail "无法创建 $DATA_DIR/icons"
install_bin "$CLI_SRC" "$BIN_DIR/lumaflow" || fail "安装 CLI 失败"
install_bin "$STUDIO_SRC" "$BIN_DIR/lumaflow-studio" || fail "安装 Studio 失败"
if [ -f "$ICON_SRC" ]; then
  install_bin "$ICON_SRC" "$ICON_DST" || fail "安装图标失败"
else
  warn "未找到图标 $ICON_SRC，菜单将缺少图标"
fi

if [ -n "$DESKTOP_DST" ]; then
  make_dir "$(dirname "$DESKTOP_DST")" || fail "无法创建菜单目录"
  {
    echo "[Desktop Entry]"
    echo "Type=Application"
    echo "Version=1.0"
    echo "Name=LumaFlow Studio"
    echo "GenericName=Lightstick Choreography Editor"
    echo "Comment=Parametric lightstick choreography editor"
    echo "Exec=$BIN_DIR/lumaflow-studio"
    echo "Icon=$ICON_DST"
    echo "Terminal=false"
    echo "Categories=AudioVideo;Graphics;"
    echo "Keywords=lightstick;lighting;choreography;"
    echo "StartupNotify=true"
  } | write_file "$DESKTOP_DST" || fail "创建菜单项失败"
  [ "$USE_SUDO" -eq 1 ] && sudo chmod 644 "$DESKTOP_DST" || chmod 644 "$DESKTOP_DST"
  ok "已创建菜单项: $DESKTOP_DST"
fi

if [ -n "$SHORTCUT_DST" ]; then
  link_target="$DESKTOP_DST"
  if [ -z "$link_target" ]; then
    link_target="$DATA_DIR/lumaflow-studio.desktop"
    {
      echo "[Desktop Entry]"
      echo "Type=Application"
      echo "Version=1.0"
      echo "Name=LumaFlow Studio"
      echo "Exec=$BIN_DIR/lumaflow-studio"
      echo "Icon=$ICON_DST"
      echo "Terminal=false"
      echo "Categories=AudioVideo;Graphics;"
    } | write_file "$link_target" || fail "创建快捷方式源文件失败"
    chmod 644 "$link_target" 2>/dev/null || true
  fi
  ln -sfn "$link_target" "$SHORTCUT_DST" || fail "创建桌面快捷方式失败"
  ok "已创建桌面快捷方式: $SHORTCUT_DST"
fi

RC="" PATHLINE=""
if [ "$ADD_PATH" -eq 1 ]; then
  case "${SHELL:-}" in
    */zsh*)  RC="$HOME/.zshrc" ;;
    */fish*) RC="$HOME/.config/fish/config.fish" ;;
    *)       RC="$HOME/.bashrc" ;;
  esac
  [ -f "$RC" ] || { mkdir -p "$(dirname "$RC")"; touch "$RC"; }
  if grep -F -q -- "$BIN_DIR" "$RC"; then
    warn "$RC 中已含 $BIN_DIR，跳过写入"
    RC=""
  else
    if [[ "$RC" == *fish* ]]; then
      PATHLINE="set -gx PATH \"$BIN_DIR\" \$PATH"
    else
      PATHLINE="export PATH=\"$BIN_DIR:\$PATH\""
    fi
    cp -p "$RC" "$RC.lumaflow.bak" 2>/dev/null || true
    { printf '\n# Added by LumaFlow installer\n%s\n' "$PATHLINE"; } >> "$RC" || fail "写入 PATH 失败"
    ok "已写入 PATH 到 $RC（原文件备份为 $RC.lumaflow.bak）"
    warn "新开终端或执行 source $RC 后生效"
  fi
fi

# 7) 写安装清单（供 uninstall 回滚）
make_dir "$(dirname "$MANIFEST")" || fail "无法创建清单目录"
{
  echo "# LumaFlow install manifest"
  echo "SUDO=$USE_SUDO"
  echo "BIN=$BIN_DIR/lumaflow"
  echo "BIN=$BIN_DIR/lumaflow-studio"
  [ -f "$ICON_DST" ] && echo "ICON=$ICON_DST"
  [ -n "$DESKTOP_DST" ] && echo "DESKTOP=$DESKTOP_DST"
  [ -n "$SHORTCUT_DST" ] && echo "SHORTCUT=$SHORTCUT_DST"
  [ -n "$RC" ] && { echo "RC=$RC"; echo "PATHLINE=$PATHLINE"; }
  echo "DIR=$(dirname "$ICON_DST")"
  echo "DIR=$DATA_DIR"
  echo "DIR=$BIN_DIR"
} > "$MANIFEST" || fail "写入安装清单失败"
# 卸载函数按 key 取最后一个 BIN，这里改写为多行等价处理
ok "安装清单: $MANIFEST"

echo
ok "安装完成！"
echo "  lumaflow --version      # 验证 CLI"
echo "  lumaflow-studio         # 启动桌面端（或应用菜单）"
echo "  卸载: scripts/install.sh uninstall"
