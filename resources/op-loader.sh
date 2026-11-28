# Atomic agent 1Password loader v1. Source this before any `op` call:
#   source ~/.config/atomic/op-loader.sh
# Prefers a scoped service-account token (no fingerprint prompt). Falls back
# to the desktop app (may prompt on the Mac) when the token file is absent.
# Never prints the token.
if [ -f "$HOME/.config/atomic/service-account.env" ]; then
  set -a
  . "$HOME/.config/atomic/service-account.env"
  set +a
fi
