#!/bin/bash
# Double-click to start Codriver on a Mac. The first run downloads Node into this folder
# (nothing is installed system-wide), installs the app and gets the speech models.
cd "$(dirname "$0")" || exit 1
fail() { echo; echo "Something went wrong in the step above. Nothing was changed outside this folder."; read -r -p "Press Return to close."; exit 1; }
ARCH=$([ "$(uname -m)" = "arm64" ] && echo arm64 || echo x64)
NODE_DIR="$PWD/runtime/node-v22.12.0-darwin-$ARCH"
if [ ! -x "$NODE_DIR/bin/node" ]; then
  echo "Getting Node, one time, about 45 MB"
  mkdir -p runtime
  curl -L --fail -o runtime/node.tar.gz "https://nodejs.org/dist/v22.12.0/node-v22.12.0-darwin-$ARCH.tar.gz" || fail
  tar -xzf runtime/node.tar.gz -C runtime || fail
  rm -f runtime/node.tar.gz
fi
export PATH="$NODE_DIR/bin:$PATH"
if [ ! -d node_modules/electron/dist ]; then
  echo "Installing, one time. This takes a few minutes."
  npm install --no-audit --no-fund || fail
fi
npm run setup || fail
npm start
