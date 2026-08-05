#!/usr/bin/env bash

# This file is sourced by the scheduler wrappers. It deliberately parses only
# literal KEY=value assignments for keys named by the caller. It never evals or
# sources runtime data, so command substitutions and shell syntax in an env file
# remain inert strings.

bfz_env_trim() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
}

bfz_env_key_is_allowed() {
  local candidate="$1"
  local allowed_key=""
  shift

  for allowed_key in "$@"; do
    if [[ "$candidate" == "$allowed_key" ]]; then
      return 0
    fi
  done
  return 1
}

bfz_parse_literal_env_value() {
  local input=""
  local quote=""
  local character=""
  local next_character=""
  local remainder=""
  local parsed=""
  local decoded=""
  local index=0
  local length=0
  local closing_index=-1
  local escaped=0

  input="$(bfz_env_trim "$1")"
  length="${#input}"
  if [[ "$length" -eq 0 ]]; then
    BFZ_PARSED_ENV_VALUE=""
    return 0
  fi

  quote="${input:0:1}"
  if [[ "$quote" == "'" || "$quote" == '"' ]]; then
    index=1
    while [[ "$index" -lt "$length" ]]; do
      character="${input:$index:1}"
      if [[ "$character" == "$quote" ]]; then
        if [[ "$quote" == "'" || "$escaped" == "0" ]]; then
          closing_index="$index"
          break
        fi
      fi
      if [[ "$quote" == '"' && "$character" == "\\" && "$escaped" == "0" ]]; then
        escaped=1
      else
        escaped=0
      fi
      index=$((index + 1))
    done
    if [[ "$closing_index" -lt 1 ]]; then
      return 1
    fi
    parsed="${input:1:$((closing_index - 1))}"
    remainder="$(bfz_env_trim "${input:$((closing_index + 1))}")"
    if [[ -n "$remainder" && "${remainder:0:1}" != "#" ]]; then
      return 1
    fi
    if [[ "$quote" == '"' ]]; then
      # Match the safe, non-interpolating subset of ordinary dotenv quoting.
      # This decodes only standard character escapes. Dollar signs, command
      # substitutions, and unknown escapes remain literal and are never evaled.
      decoded=""
      index=0
      length="${#parsed}"
      while [[ "$index" -lt "$length" ]]; do
        character="${parsed:$index:1}"
        if [[ "$character" == "\\" && "$((index + 1))" -lt "$length" ]]; then
          next_character="${parsed:$((index + 1)):1}"
          case "$next_character" in
            n)
              decoded+=$'\n'
              index=$((index + 2))
              continue
              ;;
            r)
              decoded+=$'\r'
              index=$((index + 2))
              continue
              ;;
            t)
              decoded+=$'\t'
              index=$((index + 2))
              continue
              ;;
            '"'|\\)
              decoded+="$next_character"
              index=$((index + 2))
              continue
              ;;
          esac
        fi
        decoded+="$character"
        index=$((index + 1))
      done
      parsed="$decoded"
    fi
    BFZ_PARSED_ENV_VALUE="$parsed"
    return 0
  fi

  index=0
  while [[ "$index" -lt "$length" ]]; do
    character="${input:$index:1}"
    if [[ "$character" == "#" && ( "$index" -eq 0 || "$previous" =~ [[:space:]] ) ]]; then
      input="${input:0:$index}"
      break
    fi
    previous="$character"
    index=$((index + 1))
  done
  BFZ_PARSED_ENV_VALUE="$(bfz_env_trim "$input")"
}

bfz_load_allowed_env_file() {
  local env_file="$1"
  local raw_line=""
  local line=""
  local key=""
  local raw_value=""
  local file_owner=""
  local file_mode=""
  local current_uid=""
  local seen_keys=$'\n'
  shift

  if [[ -L "$env_file" ]]; then
    printf 'refusing symlink environment file: %s\n' "$env_file" >&2
    return 1
  fi
  [[ -f "$env_file" ]] || return 0
  current_uid="$(id -u)"
  if file_owner="$(stat -f '%u' "$env_file" 2>/dev/null)" \
    && file_mode="$(stat -f '%Lp' "$env_file" 2>/dev/null)"; then
    :
  else
    file_owner="$(stat -c '%u' "$env_file" 2>/dev/null)" || return 1
    file_mode="$(stat -c '%a' "$env_file" 2>/dev/null)" || return 1
  fi
  if [[ "$file_owner" != "$current_uid" || "$file_mode" != "600" ]]; then
    printf 'environment file must be owned by uid %s with mode 0600: %s\n' \
      "$current_uid" "$env_file" >&2
    return 1
  fi

  while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
    raw_line="${raw_line%$'\r'}"
    line="$(bfz_env_trim "$raw_line")"
    [[ -n "$line" && "${line:0:1}" != "#" ]] || continue

    if [[ "$line" =~ ^export[[:space:]]+ ]]; then
      line="$(bfz_env_trim "${line#export}")"
    fi
    [[ "$line" == *"="* ]] || continue

    key="$(bfz_env_trim "${line%%=*}")"
    bfz_env_key_is_allowed "$key" "$@" || continue
    if [[ "$seen_keys" == *$'\n'"$key"$'\n'* ]]; then
      printf 'duplicate allowed environment key %s in %s\n' "$key" "$env_file" >&2
      return 1
    fi
    seen_keys+="$key"$'\n'
    raw_value="${line#*=}"
    if ! bfz_parse_literal_env_value "$raw_value"; then
      printf 'invalid literal value for allowed environment key %s in %s\n' "$key" "$env_file" >&2
      return 1
    fi
    printf -v "$key" '%s' "$BFZ_PARSED_ENV_VALUE"
    export "$key"
  done < "$env_file"
}

bfz_clear_env_keys() {
  local key=""
  for key in "$@"; do
    unset "$key"
  done
}

bfz_append_child_env() {
  local key="$1"
  local value=""

  if [[ "${!key+x}" == "x" ]]; then
    value="${!key}"
    BFZ_CHILD_ENV+=("$key=$value")
  fi
}
