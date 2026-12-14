#!/usr/bin/env bash
# LumaFlow Studio 的 Linux 构建入口，对标 Windows 的 Studio.cmd。
# 用法: ./Studio.sh [run|build|dev|test|env|install|uninstall|help]
# 脚本只读检测环境；PATH 未配置的工具会从常见安装目录回退查找，
# 不会修改系统配置，也不会自动安装依赖。
# install/uninstall 交由 scripts/install.sh 交互式完成，需用户逐项确认。

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STUDIO="$ROOT/apps/studio"
SCRIPTS="$ROOT/scripts"

# ---- PATH 回退: 先按环境变量查找，再按常见安装目录 -------------------------
COMMON_DIRS=(
  "${HOME:-}/.cargo/bin"
  /usr/local/cargo/bin
  /opt/rust/bin
  /usr/local/bin
  /usr/bin
  /bin
  /opt/homebrew/bin
)
resolve_to_path() { # cmd -> 把所在目录前置到 PATH
  local cmd="$1" d base
  if command -v "$cmd" >/dev/null 2>&1; then return 0; fi
  for d in "${COMMON_DIRS[@]}"; do
    if [ -x "$d/$cmd" ]; then PATH="$d:$PATH"; export PATH; return 0; fi
  done
  for base in "${HOME:-}/.nvm/versions/node" "${HOME:-}/.local/share/fnm/node-versions"; do
    [ -d "$base" ] || continue
    for d in "$base"/*/bin; do
      if [ -x "$d/$cmd" ]; then PATH="$d:$PATH"; export PATH; return 0; fi
    done
  done
  return 1
}

CARGO="$( (resolve_to_path cargo && command -v cargo) || true )"
NPM="$(   (resolve_to_path npm   && command -v npm)   || true )"
NODE="$(  (resolve_to_path node  && command -v node)  || true )"
export RUST_BACKTRACE="${RUST_BACKTRACE:-1}"

fail() { echo "Studio 构建失败: $1" >&2; exit 1; }

need_cargo() { [ -n "$CARGO" ] || fail "未找到 cargo，请安装 Rust stable 或运行 ./scripts/check-env.sh"; }
need_node()  { [ -n "$NPM" ] && [ -n "$NODE" ] || fail "未找到 Node.js/npm，请安装 Node.js LTS"; }

help() {
  cat <<'EOF'
用法: ./Studio.sh [run|build|dev|test|env|install|uninstall|help]
  env       运行环境自检 (scripts/check-env.sh)
  run       构建并启动桌面应用 (内嵌前端资源)
  build     构建桌面调试版到 apps/studio/src-tauri/target/desktop/debug/
  dev       启动 Tauri + Vite 热更新开发窗口
  test      前端测试 + Rust 工作区测试 + CLI 播放头往返测试
  install   交互式安装：选择位置、菜单、快捷方式、PATH（scripts/install.sh）
  uninstall 按安装清单回滚，逐项确认；追加 --all 可跳过确认
  help      显示本帮助
EOF
}

ensure_deps() {
  need_node
  if [ ! -x "$STUDIO/node_modules/.bin/tauri" ]; then
    echo "安装前端依赖 (npm ci) ..."
    ( cd "$STUDIO" && "$NPM" ci ) || fail "npm ci 失败"
  fi
}

build_cli() {
  need_cargo
  echo "构建 CLI ..."
  "$CARGO" build --locked --manifest-path "$ROOT/Cargo.toml" --target-dir "$ROOT/target" -p lumaflow-cli \
    || fail "CLI 构建失败"
}

build_frontend() {
  need_node
  echo "构建前端 (含缓存校验) ..."
  "$NODE" "$STUDIO/scripts/build-local.mjs" || fail "前端构建失败"
}

build_desktop() {
  need_cargo
  build_frontend
  echo "构建桌面端 ..."
  export CARGO_BUILD_BUILD_DIR="$STUDIO/src-tauri/target"
  export CARGO_TARGET_DIR="$STUDIO/src-tauri/target/desktop"
  "$CARGO" build --manifest-path "$STUDIO/src-tauri/Cargo.toml" --features tauri/custom-protocol \
    || fail "桌面端构建失败"
  echo "产物: $CARGO_TARGET_DIR/debug/lumaflow-studio"
}

run_desktop() {
  build_desktop
  "$CARGO_TARGET_DIR/debug/lumaflow-studio"
}

dev_desktop() {
  build_cli
  need_node
  export CARGO_BUILD_BUILD_DIR="$STUDIO/src-tauri/target"
  export CARGO_TARGET_DIR="$STUDIO/src-tauri/target/dev-app"
  export CARGO_PROFILE_DEV_DEBUG="${CARGO_PROFILE_DEV_DEBUG:-1}"
  ( cd "$STUDIO" && "$NPM" run tauri dev )
}

run_tests() {
  need_cargo
  need_node
  "$NODE" --test "$STUDIO/scripts/test-build-local.mjs" || fail "构建脚本测试失败"
  ( cd "$STUDIO" && "$NPM" test ) || fail "前端测试失败"
  "$CARGO" test --manifest-path "$ROOT/Cargo.toml" --workspace || fail "工作区测试失败"
  "$CARGO" build --manifest-path "$ROOT/Cargo.toml" -p lumaflow-cli || fail "CLI 构建失败"
  export LUMAFLOW_TEST_CLI="$ROOT/target/debug/lumaflow"
  export CARGO_BUILD_BUILD_DIR="$STUDIO/src-tauri/target"
  export CARGO_TARGET_DIR="$STUDIO/src-tauri/target/desktop"
  "$CARGO" test --manifest-path "$STUDIO/src-tauri/Cargo.toml" --lib || fail "桌面会话测试失败"
  echo "全部测试通过"
}

MODE="${1:-run}"
case "$MODE" in
  help|-h|--help) help ;;
  env)  "$SCRIPTS/check-env.sh" || true ;;
  run)  ensure_deps; build_cli; run_desktop ;;
  build) ensure_deps; build_cli; build_desktop ;;
  dev)  ensure_deps; dev_desktop ;;
  test) ensure_deps; run_tests ;;
  install)
    shift
    exec "$SCRIPTS/install.sh" "$@"
    ;;
  uninstall)
    shift
    exec "$SCRIPTS/install.sh" uninstall "$@"
    ;;
  *)    help; echo "未知命令: $MODE" >&2; exit 2 ;;
esac
