#!/usr/bin/env bash
# LumaFlow Studio 的 Linux 构建入口，对标 Windows 的 Studio.cmd。
# 用法: ./Studio.sh [run|build|dev|test|env|help]
# 脚本只读检测环境；PATH 未配置的工具会从常见安装目录回退查找，
# 回退目录会前置到本脚本及其所有子进程的 PATH，不会写入系统配置。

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
# 版本管理器目录：尊重环境变量，未设置时回退到默认位置。
# 覆盖"shell 未 source nvm.sh/fnm、但 NVM_DIR/FNM_DIR 已导出"的场景。
VM_DIRS=(
  "${NVM_DIR:-${HOME:-}/.nvm}/versions/node"
  "${FNM_DIR:-${HOME:-}/.local/share/fnm}/node-versions"
)

# 直接在当前 shell 调用：找到后把目录前置到 PATH 并 export，
# 使 npm / tauri / build-local.mjs 等所有子进程都能继承回退目录。
# 不能用 $( ...) 或管道包住调用，否则 PATH 改动只留在子 shell。
resolve_to_path() { # cmd -> 把所在目录前置到 PATH（当前 shell 生效）
  local cmd="$1" d base
  if command -v "$cmd" >/dev/null 2>&1; then return 0; fi
  for d in "${COMMON_DIRS[@]}" "${VM_DIRS[@]}"; do
    if [ -x "$d/$cmd" ]; then PATH="$d:$PATH"; export PATH; return 0; fi
  done
  # 版本管理器的版本目录是 <base>/*/bin，展开后逐个检查
  for base in "${VM_DIRS[@]}"; do
    [ -d "$base" ] || continue
    for d in "$base"/*/bin; do
      if [ -x "$d/$cmd" ]; then PATH="$d:$PATH"; export PATH; return 0; fi
    done
  done
  return 1
}

# 先解析（在当前 shell 修改 PATH），再记录绝对路径；顺序不可调换。
resolve_to_path cargo || true
resolve_to_path npm || true
resolve_to_path node || true
CARGO="$(command -v cargo || true)"
NPM="$(command -v npm || true)"
NODE="$(command -v node || true)"
export RUST_BACKTRACE="${RUST_BACKTRACE:-1}"

fail() { echo "Studio 构建失败: $1" >&2; exit 1; }

need_cargo() { [ -n "$CARGO" ] || fail "未找到 cargo，请安装 Rust stable 或运行 ./scripts/check-env.sh"; }
need_node()  { [ -n "$NPM" ] && [ -n "$NODE" ] || fail "未找到 Node.js/npm，请安装 Node.js LTS"; }

help() {
  cat <<'EOF'
用法: ./Studio.sh [run|build|dev|test|env|help]
  env     运行环境自检 (scripts/check-env.sh)
  run     构建并启动桌面应用 (内嵌前端资源)
  build   构建桌面调试版到 apps/studio/src-tauri/target/desktop/debug/
  dev     启动 Tauri + Vite 热更新开发窗口
  test    前端测试 + Rust 工作区测试 + CLI 播放头往返测试
  help    显示本帮助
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
  *)    help; echo "未知命令: $MODE" >&2; exit 2 ;;
esac
