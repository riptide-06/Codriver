#!/bin/bash
# Claude Code's own sign-in. Codriver never sees your login.
cd "$(dirname "$0")" || exit 1
ARCH=$([ "$(uname -m)" = "arm64" ] && echo arm64 || echo x64)
CLAUDE="node_modules/@anthropic-ai/claude-agent-sdk-darwin-$ARCH/claude"
if [ ! -x "$CLAUDE" ]; then
  echo 'Run "Start Codriver" once first, then come back to this.'
else
  "$CLAUDE" auth login
fi
read -r -p "Press Return to close."
