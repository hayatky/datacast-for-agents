#!/usr/bin/env bash
set -e

fail() {
  printf 'datacast.sh: %s\n' "$2" >&2
  exit "$1"
}

resolve_mount_path() {
  local path=$1 kind=$2 resolved
  [[ $path == /* ]] || path=$PWD/$path
  [[ $path != *$'\n'* ]] || fail 2 "Newline in the $kind path"
  [[ -f $path && -r $path ]] || fail 3 "Expected a readable $kind file"
  # Preserve trailing newlines in symlink targets, removing only realpath's line ending.
  resolved=$(realpath "$path" && printf x) || fail 3 "Cannot resolve $kind path"
  resolved=${resolved%$'\n'x}
  [[ $resolved != *$'\n'* ]] || fail 2 "Newline in the $kind path"
  [[ $resolved != *:* ]] || fail 2 "Docker -v does not support colons in the $kind path"
  printf '%s' "$resolved"
}

run=(docker run --rm)
if [[ ${DATACAST_MIRAKURUN_URL+x} ]]; then
  run+=(-e DATACAST_MIRAKURUN_URL)
fi

# Informational commands never need access to host files.
for arg in "$@"; do
  case $arg in
    --) break ;;
    --help|-h|--version|-v) exec "${run[@]}" "${DATACAST_IMAGE:-ghcr.io/hayatky/datacast-for-agents:latest}" "$@" ;;
  esac
done

args=()
cfg=
no_config=
command_name=
ts=
while (( $# )); do
  case $1 in
    --)
      args+=("$@")
      shift
      for arg in "$@"; do
        [[ $arg == -* ]] && continue
        command_name=${command_name:-$arg}
        break
      done
      break
      ;;
    --no-config) no_config=1; args+=("$1") ;;
    --config|--config=*)
      [[ -z $cfg ]] || fail 2 'Duplicate --config'
      if [[ $1 == --config ]]; then
        shift
        [[ $# -gt 0 && $1 != -* ]] || fail 2 'Expected --config PATH'
        cfg=$1
      else
        cfg=${1#--config=}
      fi
      [[ -n $cfg ]] || fail 2 'Empty --config'
      args+=(--config /config/config.toml)
      ;;
    --ts|--ts=*)
      [[ -z $ts ]] || fail 2 'Duplicate --ts'
      if [[ $1 == --ts ]]; then
        shift
        [[ $# -gt 0 && $1 != -* ]] || fail 2 'Expected --ts PATH (use --ts=PATH for a leading dash)'
        ts=$1
      else
        ts=${1#--ts=}
      fi
      [[ -n $ts ]] || fail 2 'Empty --ts'
      # Docker -v can create a directory for a missing source.
      ts=$(resolve_mount_path "$ts" TS) || exit $?
      run+=(-v "$ts:/input/stream.ts:ro")
      args+=(--ts /input/stream.ts)
      ;;
    fetch|services|stations) command_name=${command_name:-$1}; args+=("$1") ;;
    *) args+=("$1") ;;
  esac
  shift
done

[[ -z $cfg || -z $no_config ]] || fail 2 'Cannot specify both --config and --no-config'
if [[ -z $no_config && ( $command_name == fetch || $command_name == services ) ]]; then
  if [[ -z $cfg ]]; then
    cfg=${DATACAST_CONFIG:-}
    base=
    if [[ $XDG_CONFIG_HOME == /* ]]; then
      base=$XDG_CONFIG_HOME
    elif [[ -n $HOME ]]; then
      base=$HOME/.config
    fi
    if [[ -z $cfg && -n $base ]]; then
      default=$base/datacast-for-agents/config.toml
      if [[ -e $default ]]; then cfg=$default; fi
    fi
    if [[ -n $cfg ]]; then run+=(-e DATACAST_CONFIG=/config/config.toml); fi
  fi
  if [[ -n $cfg ]]; then
    cfg=$(resolve_mount_path "$cfg" config) || exit $?
    run+=(-v "$cfg:/config/config.toml:ro")
  fi
fi

exec "${run[@]}" "${DATACAST_IMAGE:-ghcr.io/hayatky/datacast-for-agents:latest}" "${args[@]}"
