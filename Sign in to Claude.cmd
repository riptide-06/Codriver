@echo off
cd /d "%~dp0"
set "CLAUDE=node_modules\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe"
if not exist "%CLAUDE%" (
  echo Run "Start Codriver" once first, then come back to this.
  pause
  goto :eof
)
echo This is Claude Code's own sign-in. Codriver never sees your login.
"%CLAUDE%" auth login
pause
