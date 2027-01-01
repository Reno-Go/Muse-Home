#!/usr/bin/env bash
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"
# Registered-script launcher: the hook runtime executes the
# script content saved at registration, not the file under
# ~/hooks/scripts/ (that file is only a mirror, and updating a
# hook rewrites it as a real copy). So the saved script is this
# thin launcher, which execs the repository file — updating
# vm/hooks/home-tts-keepalive.sh in the repository then applies
# from the next poll with no re-registration. Register this
# file's exact content as the hook script (see vm/install.sh).
slug="${HOME_SPACE_SLUG:-}"
if [ -z "$slug" ]; then
  slug=$(tr -d ' \t\r\n' < "${HOME_VOICE_RUNTIME_DIR:-${HOME_TTS_RUNTIME_DIR:-$HOME/workspace/tools/home-tts-runtime}}/space-slug" 2>/dev/null || echo home)
fi
[ -n "$slug" ] || slug=home
exec bash "${HOME_WORKSPACE:-$HOME/workspace}/ts-spaces/$slug/vm/hooks/home-tts-keepalive.sh"
