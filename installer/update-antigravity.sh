#!/usr/bin/env bash
#
# update-antigravity.sh — download & update Google Antigravity to the latest release.
#
# Downloads the official tarball straight from Google's CDN and installs it
# user-local (under ~/.local, no sudo, no conflict with pacman-owned files).
#
# The "latest version + build id" is resolved from the actively-maintained AUR
# PKGBUILD, because Google's CDN has no stable "latest" alias — the download URL
# embeds an opaque build number that only the packagers keep current.
#
#   update-antigravity.sh            # update both Antigravity IDE and Antigravity 2.0 (Hub)
#   update-antigravity.sh --ide      # update the Antigravity IDE only (VS Code fork; what /ide talks to)
#   update-antigravity.sh --hub      # update the Antigravity 2.0 desktop/hub app only
#   update-antigravity.sh --all      # explicitly update both IDE and Hub
#   update-antigravity.sh --force    # reinstall even if already on the latest build
#   update-antigravity.sh --check    # only report installed-vs-latest, install nothing
#
set -euo pipefail

# ---------------------------------------------------------------- configuration
PRODUCTS=()
FORCE=0
CHECK_ONLY=0
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_DIR="$HOME/.local/bin"
APPS_DIR="$DATA_HOME/applications"

die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }
info() { printf '\033[36m==>\033[0m %s\n' "$*"; }

usage() { grep -E '^#( |$)' "$0" | sed 's/^# \{0,1\}//'; exit 0; }

# ------------------------------------------------------------------- parse args
while [ $# -gt 0 ]; do
  case "$1" in
    --hub)          PRODUCTS=("hub") ;;
    --ide)          PRODUCTS=("ide") ;;
    --all)          PRODUCTS=("ide" "hub") ;;
    --force|-f)     FORCE=1 ;;
    --check|-n)     CHECK_ONLY=1 ;;
    -h|--help)      usage ;;
    *)              die "unknown option: $1 (try --help)" ;;
  esac
  shift
done

[ "${#PRODUCTS[@]}" -gt 0 ] || PRODUCTS=("ide" "hub")

command -v curl >/dev/null || die "curl is required"
command -v tar  >/dev/null || die "tar is required"

# ------------------------------------------------------------------ macOS (Homebrew)
# The tarball path below is Linux-only. On macOS Google ships both apps as Homebrew
# casks, which are marked "auto updates", so plain `brew upgrade` skips them: --greedy.
update_mac() {
  local p cask app latest installed newest
  command -v brew >/dev/null || die "Homebrew is required on macOS"
  command -v jq   >/dev/null || die "jq is required on macOS"
  for p in "${PRODUCTS[@]}"; do
    case "$p" in
      ide) cask="antigravity-ide"; app="/Applications/Antigravity IDE.app" ;;
      hub) cask="antigravity";     app="/Applications/Antigravity.app" ;;
    esac
    latest="$(brew info --cask --json=v2 "$cask" | jq -r '.casks[0].version | split(",")[0]')"
    [ -n "$latest" ] && [ "$latest" != "null" ] || die "could not read the $cask cask version"
    installed="$(defaults read "$app/Contents/Info" CFBundleShortVersionString 2>/dev/null || echo "(none)")"
    info "$cask   Installed: $installed   Latest: $latest"

    # The app may have updated itself past the cask; never downgrade it.
    newest="$(printf '%s\n%s\n' "$installed" "$latest" | sort -V | tail -1)"
    if [ "$installed" = "$latest" ] || { [ "$installed" != "(none)" ] && [ "$newest" = "$installed" ]; }; then
      [ "$CHECK_ONLY" -eq 1 ] && { echo "up to date"; continue; }
      [ "$FORCE" -eq 0 ] && { info "Already up to date (use --force to reinstall)."; continue; }
    elif [ "$CHECK_ONLY" -eq 1 ]; then
      echo "update available: $latest"; continue
    fi

    # Swapping the bundle under a running app breaks it, as on Linux.
    if pgrep -f "^$app/Contents/MacOS/" >/dev/null; then
      die "$(basename "$app" .app) is running — quit it first, then re-run"
    fi

    if brew list --cask "$cask" >/dev/null 2>&1; then
      if [ "$FORCE" -eq 1 ]; then brew reinstall --cask "$cask"; else brew upgrade --cask --greedy "$cask"; fi
    else
      # A hand-installed app: let brew replace and manage it. Settings in ~/Library stay.
      brew install --cask --force "$cask"
    fi
    info "Done. $cask $(defaults read "$app/Contents/Info" CFBundleShortVersionString) installed."
  done
}

if [ "$(uname -s)" = "Darwin" ]; then
  update_mac
  exit 0
fi

# --------------------------------------------------------------- architecture
case "$(uname -m)" in
  x86_64)         ARCH_DIR="linux-x64" ;;
  aarch64|arm64)  ARCH_DIR="linux-arm" ;;
  *)              die "unsupported architecture: $(uname -m)" ;;
esac

# ----------------------------------------------------- per-product update
update_product() {
  local PRODUCT="$1"
  local AUR_PKG SLUG PRETTY TARGET STAMP PKGBUILD VER BUILD SHA256 LATEST URL INSTALLED TMP SRC CLI GUI ICON

  case "$PRODUCT" in
    ide)
      AUR_PKG="antigravity-ide"
      SLUG="antigravity-ide"
      PRETTY="Antigravity IDE"
      ;;
    hub)
      AUR_PKG="antigravity"
      SLUG="antigravity"
      PRETTY="Antigravity"
      ;;
  esac

  TARGET="$DATA_HOME/$SLUG"          # where the app tree lives
  STAMP="$TARGET/.version"           # records the installed "<ver>-<build>"

  # ------------------------------------- resolve latest version+build
  # IDE: ask Google's own update server (the one the IDE's "Update is available"
  # dialog uses). The AUR PKGBUILD lags it by days. A dummy commit makes the server
  # always answer with the newest build; "no_hostname" avoids sending a host hash.
  info "Resolving latest $PRETTY version…"
  VER=""; BUILD=""; SHA256=""
  if [ "$PRODUCT" = "ide" ]; then
    local UPD
    UPD="$(curl -fsSL "https://antigravity-ide-auto-updater-974169037036.us-central1.run.app/api/update/${ARCH_DIR}/stable/0000000000000000000000000000000000000000/no_hostname" 2>/dev/null || true)"
    if [[ "$(grep -oP '"url":"\K[^"]+' <<<"$UPD")" =~ /stable/([0-9.]+)-([0-9]+)/ ]]; then
      VER="${BASH_REMATCH[1]}"; BUILD="${BASH_REMATCH[2]}"
      SHA256="$(grep -oP '"sha256hash":"\K[0-9a-f]{64}' <<<"$UPD" || true)"
    else
      info "Google update server gave no build; falling back to the AUR PKGBUILD."
    fi
  fi
  if [ -z "$VER" ]; then
    PKGBUILD="$(curl -fsSL "https://aur.archlinux.org/cgit/aur.git/plain/PKGBUILD?h=$AUR_PKG")" \
      || die "could not fetch PKGBUILD for $AUR_PKG from the AUR"
    VER="$(grep -oP '^pkgver=\K[0-9.]+' <<<"$PKGBUILD" | head -1)"
    BUILD="$(grep -oP '^_build=\K[0-9]+' <<<"$PKGBUILD" | head -1)"
  fi
  [ -n "$VER" ] && [ -n "$BUILD" ] || die "could not resolve the latest $PRETTY version/build"
  LATEST="$VER-$BUILD"

  # --------------------------------------------------------------- build the URL
  if [ "$PRODUCT" = "ide" ]; then
    URL="https://dl.google.com/release2/j0qc3/antigravity/stable/${VER}-${BUILD}/${ARCH_DIR}/Antigravity%20IDE.tar.gz"
  else
    URL="https://storage.googleapis.com/antigravity-public/antigravity-hub/${VER}-${BUILD}/${ARCH_DIR}/Antigravity.tar.gz"
  fi

  INSTALLED="$( [ -f "$STAMP" ] && cat "$STAMP" || echo "(none)" )"
  info "Installed: $INSTALLED   Latest: $LATEST   ($ARCH_DIR)"

  if [ "$CHECK_ONLY" -eq 1 ]; then
    [ "$INSTALLED" = "$LATEST" ] && echo "up to date" || echo "update available: $LATEST"
    return 0
  fi

  if [ "$INSTALLED" = "$LATEST" ] && [ "$FORCE" -eq 0 ]; then
    info "Already on the latest build — refreshing links & desktop entry (use --force to reinstall)."
  else
    # A running window keeps the old build's checksums in memory; swapping the
    # tree under it makes it report "installation appears to be corrupt".
    if pgrep -f "^$TARGET/" >/dev/null; then
      die "$PRETTY is running from $TARGET — close it first, then re-run"
    fi

    # --------------------------------------------------------------- download + verify
    TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' RETURN
    info "Downloading $PRETTY $LATEST…"
    curl -fL --progress-bar -o "$TMP/pkg.tar.gz" "$URL" \
      || die "download failed: $URL"
    gzip -t "$TMP/pkg.tar.gz" || die "downloaded file is not a valid gzip archive"
    if [ -n "$SHA256" ]; then
      echo "$SHA256  $TMP/pkg.tar.gz" | sha256sum -c --quiet - || die "sha256 mismatch for $URL"
    fi

    info "Extracting…"
    tar -xzf "$TMP/pkg.tar.gz" -C "$TMP"
    SRC="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -1)"
    [ -n "$SRC" ] && [ -d "$SRC" ] || die "unexpected archive layout"

    # --------------------------------------------------------------- atomic install
    info "Installing to $TARGET…"
    mkdir -p "$DATA_HOME" "$BIN_DIR" "$APPS_DIR"
    rm -rf "$TARGET.new" "$TARGET.old"
    mv "$SRC" "$TARGET.new"
    [ -d "$TARGET" ] && mv "$TARGET" "$TARGET.old"
    mv "$TARGET.new" "$TARGET"
    rm -rf "$TARGET.old"
    printf '%s\n' "$LATEST" > "$STAMP"
  fi

  # --------------------------------------------------------------- cli + desktop entry
  mkdir -p "$BIN_DIR" "$APPS_DIR"
  CLI=""
  if [ -x "$TARGET/bin/$SLUG" ]; then
    CLI="$TARGET/bin/$SLUG"
  elif [ -d "$TARGET/bin" ]; then
    CLI="$(find "$TARGET/bin" -maxdepth 1 -type f 2>/dev/null | head -1 || true)"
  elif [ -x "$TARGET/$SLUG" ]; then
    CLI="$TARGET/$SLUG"
  fi

  if [ "$PRODUCT" = "ide" ] && [ -n "$CLI" ]; then
    ln -sfn "$CLI" "$BIN_DIR/$SLUG"
    ln -sfn "$CLI" "$BIN_DIR/antigravity"
    ln -sfn "$CLI" "$BIN_DIR/antigravity-editor"
    ln -sfn "$CLI" "$BIN_DIR/ag"
  elif [ "$PRODUCT" = "hub" ] && [ -n "$CLI" ]; then
    ln -sfn "$CLI" "$BIN_DIR/antigravity-hub"
  fi

  # GUI binary (the Electron executable at the tree root).
  GUI="$TARGET/$SLUG"; [ -x "$GUI" ] || GUI="${CLI:-$TARGET/$SLUG}"
  ICON=""
  if [ -d "$TARGET/resources/app/resources/linux" ]; then
    ICON="$(find "$TARGET/resources/app/resources/linux" -name '*.png' 2>/dev/null | head -1 || true)"
  fi
  [ -n "$ICON" ] || ICON="$SLUG"

  cat > "$APPS_DIR/$SLUG.desktop" <<EOF
[Desktop Entry]
Name=$PRETTY
Comment=An agentic development platform from Google
GenericName=Text Editor
Exec=$GUI %F
Icon=$ICON
Type=Application
StartupNotify=true
StartupWMClass=$PRETTY
Categories=Development;IDE;
Keywords=antigravity;google;ide;editor;
EOF

  command -v update-desktop-database >/dev/null 2>&1 && \
    update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true

  info "Done. $PRETTY $LATEST installed."
  if [ "$PRODUCT" = "hub" ]; then
    echo "   binary : $BIN_DIR/antigravity-hub"
    echo "   launch : antigravity-hub    (or find \"$PRETTY\" in your app menu)"
  else
    echo "   binary : $BIN_DIR/$SLUG"
    echo "   launch : $SLUG    (or find \"$PRETTY\" in your app menu)"
  fi
}

# ----------------------------------------------------- sync language_server into IDE
sync_ide_language_server() {
  local HUB_LS="$DATA_HOME/antigravity/resources/bin/language_server"
  local IDE_LS_DIR="$DATA_HOME/antigravity-ide/resources/app/extensions/antigravity/bin"
  local IDE_LS="$IDE_LS_DIR/language_server_linux_x64"

  [ -x "$HUB_LS" ] && [ -d "$IDE_LS_DIR" ] || return 0

  if [ "$CHECK_ONLY" -eq 1 ]; then
    if [ -f "$IDE_LS" ] && cmp -s "$HUB_LS" "$IDE_LS"; then
      info "IDE language_server_linux_x64 is synced with Antigravity Hub."
    else
      info "IDE language_server_linux_x64 can be upgraded from Antigravity Hub."
    fi
    return 0
  fi

  if [ -f "$IDE_LS" ] && cmp -s "$HUB_LS" "$IDE_LS" && [ "$FORCE" -eq 0 ]; then
    info "IDE language_server_linux_x64 already matches Antigravity Hub."
    return 0
  fi

  if [ -f "$IDE_LS" ] && [ ! -f "$IDE_LS.bak" ]; then
    cp -p "$IDE_LS" "$IDE_LS.bak"
  fi

  cp -p "$HUB_LS" "$IDE_LS.new"
  chmod +x "$IDE_LS.new"
  mv -f "$IDE_LS.new" "$IDE_LS"
  info "Synced newer language_server from Antigravity Hub into Antigravity IDE."
}

for p in "${PRODUCTS[@]}"; do
  update_product "$p"
done

sync_ide_language_server

# PATH sanity check
case ":$PATH:" in
  *":$BIN_DIR:"*) : ;;
  *) printf '\033[33mnote:\033[0m %s is not on your PATH — add it in ~/.zshrc:\n      export PATH="%s:$PATH"\n' "$BIN_DIR" "$BIN_DIR" ;;
esac
