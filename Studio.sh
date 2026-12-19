#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

usage() {
  echo '用法: ./Studio.sh [run | build | dev | test | env [--json] | help]'
}

mode=${1:-run}
case "$mode" in
  env) exec ./scripts/check-env.sh "${@:2}" ;;
  help|-h|--help) usage; exit 0 ;;
  run|build|dev|test) ;;
  *) usage >&2; exit 2 ;;
esac

source scripts/studio-path.sh
for tool in cargo rustc node npm; do
  command -v "$tool" >/dev/null || { echo "缺少 $tool，请运行 ./Studio.sh env" >&2; exit 1; }
done

# The debug Studio session looks for the CLI in the workspace's target/debug.
export CARGO_TARGET_DIR="$PWD/target"
export RUST_BACKTRACE=${RUST_BACKTRACE:-1}
if [[ $mode == test ]]; then
  cargo test --locked --workspace --features lumaflow-runtime/console
fi
cargo build --locked -p lumaflow-cli
cli="$CARGO_TARGET_DIR/debug/lumaflow"

cd apps/studio
[[ -x node_modules/.bin/tauri ]] || npm ci
export CARGO_TARGET_DIR="$PWD/src-tauri/target/desktop"
case "$mode" in
  dev)
    export CARGO_TARGET_DIR="$PWD/src-tauri/target/dev-app"
    exec npm run tauri dev
    ;;
  test)
    node --test scripts/test-build-local.mjs scripts/test-linux.mjs
    npm test
    LUMAFLOW_TEST_CLI="$cli" cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
    ;;
  run|build)
    node scripts/build-local.mjs
    cargo build --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
    studio="$CARGO_TARGET_DIR/debug/lumaflow-studio"
    if [[ $mode == run ]]; then exec "$studio"; fi
    echo "$studio"
    ;;
esac
