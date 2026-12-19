# shellcheck shell=bash
# Sourced by both entry points. Keep an active toolchain and never load shell profiles.
export PATH="$PATH${CARGO_HOME:+:$CARGO_HOME/bin}:$HOME/.cargo/bin:/usr/local/cargo/bin:/opt/rust/bin"

if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  nvm=${NVM_DIR:-$HOME/.nvm}
  fnm=${FNM_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/fnm}
  mapfile -t versions < <(printf '%s\n' "$nvm"/versions/node/*/bin \
    "$fnm"/node-versions/*/installation/bin | sort -Vr)
  for bin in "$fnm/aliases/default/bin" "$nvm/current/bin" "${versions[@]}"; do
    if [[ -x $bin/node && -x $bin/npm ]]; then
      export PATH="$bin:$PATH"
      break
    fi
  done
fi
export PATH="$PATH:/usr/local/bin"
