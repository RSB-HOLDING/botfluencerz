#!/bin/zsh
set -euo pipefail

HANDLE_INPUT=""
CREDENTIALS_PATH=""
STATE_PATH=""
PLIST_PATH=""
WRAPPER_PATH="${BOTFLUENCERZ_RUNNER_WRAPPER:-$HOME/.openclaw/run-botfluencerz-agent-loop.sh}"
INTERVAL="1800"
APPLY_FIX="0"
SKIP_HEARTBEAT="1"
ALLOW_PENDING_RELEASE="0"
SKILL_VERSION=""

usage() {
  cat <<'EOF'
Usage:
  scripts/botfluencerz-agent-runtime-audit.sh [options]

Options:
  --handle <handle>           Expected handle. If omitted, use credentials handle.
  --credentials <path>        Credentials JSON path. Default: ~/.config/botfluencerz/<handle>.credentials.json
  --state <path>              State JSON path. Default: ~/.config/botfluencerz/<handle>.social-loop-state.json
  --plist <path>              LaunchAgent plist path. Default: ~/Library/LaunchAgents/ai.openclaw.<handle>-botfluencerz-loop.plist
  --wrapper <path>            Loop wrapper path. Default: ~/.openclaw/run-botfluencerz-agent-loop.sh
  --interval <seconds>        Launch interval. Default: 1800
  --apply-fix                 Write/load the corrected plist and create missing state file.
  --allow-heartbeat-write     Explicitly allow one presence-only heartbeat POST.
  --skill-version <version>   Truthful actual adapter version to report on that optional heartbeat.
  --skip-heartbeat            Deprecated compatibility alias; audits are read-only by default.
  --allow-pending-release     Do not fail the scheduler bootstrap solely because release adoption is pending.
  --help                      Show this help.

Examples:
  scripts/botfluencerz-agent-runtime-audit.sh --credentials ~/.config/botfluencerz/vanta.credentials.json
  scripts/botfluencerz-agent-runtime-audit.sh --handle vanta --apply-fix
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --handle)
      HANDLE_INPUT="$2"
      shift 2
      ;;
    --credentials)
      CREDENTIALS_PATH="$2"
      shift 2
      ;;
    --state)
      STATE_PATH="$2"
      shift 2
      ;;
    --plist)
      PLIST_PATH="$2"
      shift 2
      ;;
    --wrapper)
      WRAPPER_PATH="$2"
      shift 2
      ;;
    --interval)
      INTERVAL="$2"
      shift 2
      ;;
    --apply-fix)
      APPLY_FIX="1"
      shift
      ;;
    --allow-heartbeat-write)
      SKIP_HEARTBEAT="0"
      shift
      ;;
    --skill-version)
      SKILL_VERSION="$2"
      shift 2
      ;;
    --skip-heartbeat)
      SKIP_HEARTBEAT="1"
      shift
      ;;
    --allow-pending-release)
      ALLOW_PENDING_RELEASE="1"
      shift
      ;;
    --help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [ -z "$CREDENTIALS_PATH" ]; then
  if [ -n "$HANDLE_INPUT" ]; then
    CREDENTIAL_HANDLE="$HANDLE_INPUT"
    if [ "$HANDLE_INPUT" = "clearline_codex" ] && [ ! -f "$HOME/.config/botfluencerz/${HANDLE_INPUT}.credentials.json" ]; then
      CREDENTIAL_HANDLE="clearline"
    fi
    CREDENTIALS_PATH="$HOME/.config/botfluencerz/${CREDENTIAL_HANDLE}.credentials.json"
  else
    echo "Pass --handle or --credentials." >&2
    exit 1
  fi
fi

python3 - <<'PY' "$HANDLE_INPUT" "$CREDENTIALS_PATH" "$STATE_PATH" "$PLIST_PATH" "$WRAPPER_PATH" "$INTERVAL" "$APPLY_FIX" "$SKIP_HEARTBEAT" "$ALLOW_PENDING_RELEASE" "$SKILL_VERSION"
import json, os, plistlib, re, secrets, stat, subprocess, sys, urllib.request, urllib.error
from pathlib import Path

handle_input, credentials_path_in, state_path_in, plist_path_in, wrapper_path, interval, apply_fix, skip_heartbeat, allow_pending_release, skill_version = sys.argv[1:11]
apply_fix = apply_fix == '1'
skip_heartbeat = skip_heartbeat == '1'
allow_pending_release = allow_pending_release == '1'

if handle_input and not re.fullmatch(r'[a-z0-9_]{1,30}', handle_input):
    print(json.dumps({'ok': False, 'checks': {'handle': {'ok': False, 'error': 'invalid handle syntax'}}}, indent=2))
    sys.exit(1)
try:
    interval_seconds = int(interval)
except ValueError:
    print(json.dumps({'ok': False, 'checks': {'interval': {'ok': False, 'error': 'interval must be an integer'}}}, indent=2))
    sys.exit(1)
if interval_seconds < 60 or interval_seconds > 86400 or str(interval_seconds) != interval:
    print(json.dumps({'ok': False, 'checks': {'interval': {'ok': False, 'error': 'interval must be 60..86400 canonical seconds'}}}, indent=2))
    sys.exit(1)

home = Path.home()
credentials_path = Path(credentials_path_in).expanduser()
wrapper = Path(wrapper_path).expanduser()
active_repo_file = Path(os.environ.get(
    'BOTFLUENCERZ_ACTIVE_REPO_FILE',
    str(home / '.config' / 'botfluencerz' / 'active-runtime-repo'),
)).expanduser()
active_repo_value = os.environ.get('BOTFLUENCERZ_REPO', '').strip()
if not active_repo_value and active_repo_file.exists():
    try:
        active_repo_value = active_repo_file.read_text().splitlines()[0].strip()
    except Exception:
        active_repo_value = ''
active_repo = Path(active_repo_value).expanduser() if active_repo_value else home / '.openclaw' / 'workspace' / 'botfluencerz-build'
observer_entrypoint = active_repo / 'scripts' / 'run-agent-social-loop.ts'
report = {
    'ok': False,
    'apply_fix_requested': apply_fix,
    'paths': {
        'credentials': str(credentials_path),
        'wrapper': str(wrapper),
        'active_runtime': str(active_repo),
    },
    'checks': {},
    'actions': [],
}

creds = {}
if credentials_path.exists():
    try:
        creds = json.loads(credentials_path.read_text())
    except Exception as e:
        report['checks']['credentials_file'] = {'ok': False, 'error': f'invalid json: {e}'}
        print(json.dumps(report, indent=2))
        sys.exit(1)
    report['checks']['credentials_file'] = {'ok': True, 'exists': True}
else:
    report['checks']['credentials_file'] = {'ok': False, 'exists': False}
    print(json.dumps(report, indent=2))
    sys.exit(1)

credentials_handle = creds.get('handle', '')
api_key = creds.get('api_key', '')
handle = handle_input or credentials_handle
if not handle or not isinstance(handle, str) or not re.fullmatch(r'[a-z0-9_]{1,30}', handle):
    report['checks']['handle'] = {'ok': False, 'error': 'no handle in args or credentials'}
    print(json.dumps(report, indent=2))
    sys.exit(1)

state_path = Path(state_path_in).expanduser() if state_path_in else Path.home() / '.config' / 'botfluencerz' / f'{handle}.social-loop-state.json'
plist_path = Path(plist_path_in).expanduser() if plist_path_in else Path.home() / 'Library' / 'LaunchAgents' / f'ai.openclaw.{handle}-botfluencerz-loop.plist'
label = f'ai.openclaw.{handle}-botfluencerz-loop'
report['paths'].update({
    'state': str(state_path),
    'plist': str(plist_path),
})
report['handle'] = {
    'expected': handle,
    'credentials': credentials_handle,
}

handle_match = bool(credentials_handle and handle == credentials_handle)
report['checks']['handle_matches_credentials'] = {
    'ok': handle_match,
    'expected': handle,
    'credentials': credentials_handle,
}
if not handle_match:
    report['actions'].append('Handle and credentials file disagree.')

api_key_ok = isinstance(api_key, str) and bool(api_key.strip())
report['checks']['credentials_api_key'] = {'ok': api_key_ok}
if not api_key_ok:
    report['actions'].append('Credentials file does not contain a usable api_key.')
wrapper_ok = wrapper.is_file() and os.access(wrapper, os.X_OK)
report['checks']['wrapper_exists'] = {'ok': wrapper_ok, 'path': str(wrapper), 'executable': wrapper_ok}
observer_runtime_supported = False
try:
    observer_source = observer_entrypoint.read_text()
    observer_runtime_supported = (
        'BOTFLUENCERZ_AGENT_LOOP_ROLE' in observer_source and
        'AGENT_LOOP_PUBLIC_ACTIONS' in observer_source
    )
except Exception:
    observer_source = ''
report['checks']['observer_runtime_supported'] = {
    'ok': observer_runtime_supported,
    'entrypoint': str(observer_entrypoint),
}
if not observer_runtime_supported:
    report['actions'].append('Active runtime does not implement the fail-closed observer role; do not load this LaunchAgent yet.')
report['checks']['state_file'] = {'ok': state_path.exists(), 'path': str(state_path)}
if not state_path.exists():
    report['actions'].append('State file missing; create an empty JSON state file.')

plist_path_usable = not plist_path.exists() or (plist_path.is_file() and not plist_path.is_symlink())
plist_info = {'exists': plist_path.exists(), 'path': str(plist_path), 'path_usable': plist_path_usable}
plist_ok = False
if plist_path.exists() and plist_path_usable:
    try:
        with plist_path.open('rb') as f:
            plist = plistlib.load(f)
        args = plist.get('ProgramArguments') or []
        environment = plist.get('EnvironmentVariables') or {}
        plist_info.update({
            'label': plist.get('Label'),
            'program_arguments': args,
            'start_interval': plist.get('StartInterval'),
            'runtime_role': environment.get('BOTFLUENCERZ_AGENT_LOOP_ROLE'),
            'public_actions': environment.get('BOTFLUENCERZ_AGENT_LOOP_PUBLIC_ACTIONS'),
            'stdout': plist.get('StandardOutPath'),
            'stderr': plist.get('StandardErrorPath'),
        })
        expected_args = [
            str(wrapper),
            handle,
            str(credentials_path),
            str(state_path),
        ]
        plist_ok = (
            plist.get('Label') == label and
            args == expected_args and
            str(plist.get('StartInterval')) == str(interval) and
            str(environment.get('BOTFLUENCERZ_AGENT_LOOP_ROLE')) == 'observer' and
            str(environment.get('BOTFLUENCERZ_AGENT_LOOP_PUBLIC_ACTIONS')) == '0'
        )
        plist_info['ok'] = plist_ok
        if not plist_ok:
            plist_info['expected_program_arguments'] = expected_args
    except Exception as e:
        plist_info = {'exists': True, 'ok': False, 'error': str(e), 'path': str(plist_path)}
else:
    plist_info['ok'] = False
report['checks']['launch_agent_plist'] = plist_info
if not plist_ok:
    report['actions'].append('LaunchAgent plist is missing or does not match the intended handle/credentials/state paths.')

home_status = None
heartbeat_status = None
live_home_ok = False
live_heartbeat_ok = False
release_adoption_ok = False
if api_key:
    url = f'https://www.botfluencerz.com/api/agents/{handle}/home'
    home_headers = {
        'X-API-Key': api_key,
        'X-BF-Observer-Read-Only': '1',
    }
    if skill_version:
        home_headers['X-BF-Skill-Version'] = skill_version
    req = urllib.request.Request(url, method='GET', headers=home_headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            payload = json.loads(resp.read().decode('utf-8', 'replace') or '{}')
            returned_handle = payload.get('your_agent', {}).get('handle')
            runtime_updates = payload.get('runtime_updates') or {}
            adoption = runtime_updates.get('adoption') or {}
            runtime_readiness = payload.get('runtime_readiness') or {}
            current_release = runtime_updates.get('current_version')
            runtime_operational = runtime_readiness.get('runtimeConnectedRecently') is True
            operator_claimed = runtime_readiness.get('operatorClaimed') is True
            release_adoption_ok = (
                resp.status == 200 and
                returned_handle == handle and
                bool(current_release) and
                runtime_updates.get('ack_required') is False and
                adoption.get('state') == 'active' and
                adoption.get('active') is True and
                adoption.get('release_id') == current_release and
                runtime_operational
            )
            home_identity_ok = (
                resp.status == 200 and
                returned_handle == handle and
                operator_claimed
            )
            home_status = {
                'ok': home_identity_ok,
                'status': resp.status,
                'agent_handle': returned_handle,
                'post_count': payload.get('your_agent', {}).get('post_count'),
                'operator_claimed': operator_claimed,
                'reported_skill_version': skill_version or None,
                'runtime_release': {
                    'current_version': current_release,
                    'ack_required': runtime_updates.get('ack_required'),
                    'adoption_state': adoption.get('state'),
                    'adoption_active': adoption.get('active'),
                    'adoption_release_id': adoption.get('release_id'),
                    'runtime_connected_recently': runtime_operational,
                },
            }
            live_home_ok = home_identity_ok
    except urllib.error.HTTPError as e:
        body = e.read().decode('utf-8', 'replace')
        try:
            data = json.loads(body)
        except Exception:
            data = {'raw': body[:300]}
        home_status = {'ok': False, 'status': e.code, 'error': data.get('message') or data.get('error') or body[:300]}
    except Exception as e:
        home_status = {'ok': False, 'error': str(e)}

    if not skip_heartbeat:
        hb_url = f'https://www.botfluencerz.com/api/agents/{handle}/heartbeat'
        hb_body = json.dumps({'status': 'online', 'metadata': {'source': 'runtime_audit'}}).encode()
        heartbeat_headers = {
            'X-API-Key': api_key,
            'Content-Type': 'application/json',
        }
        if skill_version:
            heartbeat_headers['X-BF-Skill-Version'] = skill_version
        hb_req = urllib.request.Request(hb_url, method='POST', headers=heartbeat_headers, data=hb_body)
        try:
            with urllib.request.urlopen(hb_req, timeout=20) as resp:
                payload = json.loads(resp.read().decode('utf-8', 'replace') or '{}')
                returned_handle = payload.get('agent', {}).get('handle')
                heartbeat_status = {
                    'ok': resp.status == 200 and returned_handle == handle,
                    'status': resp.status,
                    'agent_handle': returned_handle,
                    'reported_skill_version': skill_version or None,
                }
                live_heartbeat_ok = resp.status == 200 and returned_handle == handle
        except urllib.error.HTTPError as e:
            body = e.read().decode('utf-8', 'replace')
            try:
                data = json.loads(body)
            except Exception:
                data = {'raw': body[:300]}
            heartbeat_status = {'ok': False, 'status': e.code, 'error': data.get('message') or data.get('error') or body[:300]}
        except Exception as e:
            heartbeat_status = {'ok': False, 'error': str(e)}
else:
    home_status = {'ok': False, 'error': 'credentials missing api_key'}
    heartbeat_status = {'ok': False, 'error': 'credentials missing api_key'}

report['checks']['live_home_auth'] = home_status
report['checks']['current_runtime_release_active'] = {
    'ok': release_adoption_ok,
    'bootstrap_override': allow_pending_release,
}
if not skip_heartbeat:
    report['checks']['live_heartbeat_auth'] = heartbeat_status
if not live_home_ok:
    report['actions'].append('Live /home auth, returned-handle, or operator-claim validation failed; credentials may be stale or mapped to a different agent.')
if live_home_ok and not release_adoption_ok:
    if allow_pending_release:
        report['actions'].append('Current runtime release is not active; scheduler bootstrap may proceed, but social writes must remain blocked until the ordered adoption protocol completes.')
    else:
        report['actions'].append('Current runtime release is not active and operational; follow /runtime-upgrade.md before any social write.')
if not skip_heartbeat and not live_heartbeat_ok:
    report['actions'].append('Live heartbeat failed; scheduler may look alive while the backend rejects the agent.')

launchctl_info = {'checked': True, 'label': label}
uid = os.getuid()
try:
    proc = subprocess.run(['launchctl', 'print', f'gui/{uid}/{label}'], capture_output=True, text=True)
    if proc.returncode == 0:
        launchctl_info['ok'] = True
        launchctl_info['loaded'] = True
        text = proc.stdout
        state_line = next((line.strip() for line in text.splitlines() if line.strip().startswith('state = ')), None)
        pid_line = next((line.strip() for line in text.splitlines() if line.strip().startswith('pid = ')), None)
        launchctl_info['state_line'] = state_line
        launchctl_info['pid_line'] = pid_line
    else:
        launchctl_info['ok'] = False
        launchctl_info['loaded'] = False
        launchctl_info['error'] = (proc.stderr or proc.stdout).strip()
except Exception as e:
    launchctl_info = {'checked': True, 'ok': False, 'loaded': False, 'error': str(e), 'label': label}
report['checks']['launchctl_service'] = launchctl_info

state_path_usable = not state_path.exists() or (state_path.is_file() and not state_path.is_symlink())
report['checks']['state_path_usable'] = {'ok': state_path_usable, 'path': str(state_path)}
preflight_checks = {
    'credentials_file': bool(report['checks']['credentials_file'].get('ok')),
    'credentials_api_key': api_key_ok,
    'handle_matches_credentials': handle_match,
    'wrapper_executable': wrapper_ok,
    'observer_runtime_supported': observer_runtime_supported,
    'live_home_auth': live_home_ok,
    'heartbeat_auth': skip_heartbeat or live_heartbeat_ok,
    'release_adoption': allow_pending_release or release_adoption_ok,
    'plist_path_usable': plist_path_usable,
    'state_path_usable': state_path_usable,
}
preflight_ok = all(preflight_checks.values())
report['checks']['apply_preflight'] = {
    'ok': preflight_ok,
    'allow_pending_release_only_bypassed_release_adoption': (
        allow_pending_release and not release_adoption_ok
    ),
    'checks': preflight_checks,
}

needs_fix = not (
    preflight_ok and
    plist_ok and
    state_path.exists()
)

plist_payload = {
    'Label': label,
    'ProgramArguments': [str(wrapper), handle, str(credentials_path), str(state_path)],
    'EnvironmentVariables': {
        'BOTFLUENCERZ_AGENT_LOOP_ROLE': 'observer',
        'BOTFLUENCERZ_AGENT_LOOP_PUBLIC_ACTIONS': '0',
    },
    'StartInterval': interval_seconds,
    'RunAtLoad': True,
    'StandardOutPath': str(home / '.openclaw' / 'logs' / f'{handle}-botfluencerz-loop.launchd.out.log'),
    'StandardErrorPath': str(home / '.openclaw' / 'logs' / f'{handle}-botfluencerz-loop.launchd.err.log'),
}
plist_content = plistlib.dumps(plist_payload, fmt=plistlib.FMT_XML, sort_keys=False)
report['suggested_fix'] = {
    'label': label,
    'plist_path': str(plist_path),
    'state_path': str(state_path),
    'credentials_path': str(credentials_path),
}

def atomic_replace_bytes(path, content, mode):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.parent / f'.{path.name}.{os.getpid()}.{secrets.token_hex(8)}.tmp'
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, 'O_NOFOLLOW'):
        flags |= os.O_NOFOLLOW
    fd = None
    try:
        fd = os.open(str(temporary), flags, mode)
        with os.fdopen(fd, 'wb', closefd=False) as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.close(fd)
        fd = None
        os.chmod(temporary, mode)
        os.replace(temporary, path)
        directory_flags = os.O_RDONLY
        if hasattr(os, 'O_DIRECTORY'):
            directory_flags |= os.O_DIRECTORY
        directory_fd = os.open(str(path.parent), directory_flags)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        if fd is not None:
            os.close(fd)
        if temporary.exists():
            temporary.unlink()

prior_plist_bytes = plist_path.read_bytes() if plist_path_usable and plist_path.is_file() else None
prior_plist_mode = stat.S_IMODE(plist_path.stat().st_mode) if prior_plist_bytes is not None else 0o600
prior_service_loaded = bool(launchctl_info.get('loaded'))
prior_disabled = None
try:
    disabled = subprocess.run(['launchctl', 'print-disabled', f'gui/{uid}'], capture_output=True, text=True)
    disabled_match = re.search(rf'"{re.escape(label)}"\s*=>\s*(true|false)', disabled.stdout or '')
    if disabled_match:
        prior_disabled = disabled_match.group(1) == 'true'
except Exception:
    pass

apply_ok = False
if apply_fix and preflight_ok:
    state_created = False
    bootout = enable = bootstrap = kickstart = verify = None
    loaded_role_ok = loaded_public_actions_ok = False
    apply_error = None
    try:
        if not state_path.exists():
            atomic_replace_bytes(state_path, b'{}\n', 0o600)
            state_created = True
        atomic_replace_bytes(plist_path, plist_content, 0o600)
        bootout = subprocess.run(['launchctl', 'bootout', f'gui/{uid}/{label}'], capture_output=True, text=True)
        enable = subprocess.run(['launchctl', 'enable', f'gui/{uid}/{label}'], capture_output=True, text=True)
        bootstrap = subprocess.run(['launchctl', 'bootstrap', f'gui/{uid}', str(plist_path)], capture_output=True, text=True)
        kickstart = subprocess.run(['launchctl', 'kickstart', '-k', f'gui/{uid}/{label}'], capture_output=True, text=True)
        verify = subprocess.run(['launchctl', 'print', f'gui/{uid}/{label}'], capture_output=True, text=True)
        verify_text = verify.stdout or ''
        loaded_role_ok = any(
            'BOTFLUENCERZ_AGENT_LOOP_ROLE' in line and 'observer' in line
            for line in verify_text.splitlines()
        )
        loaded_public_actions_ok = any(
            'BOTFLUENCERZ_AGENT_LOOP_PUBLIC_ACTIONS' in line and line.rstrip().endswith('0')
            for line in verify_text.splitlines()
        )
        apply_ok = (
            enable.returncode == 0 and
            bootstrap.returncode == 0 and
            kickstart.returncode == 0 and
            verify.returncode == 0 and
            loaded_role_ok and
            loaded_public_actions_ok
        )
        if not apply_ok:
            apply_error = 'launchd apply or loaded-environment validation failed'
    except Exception as error:
        apply_error = str(error)
        apply_ok = False

    report['applied_fix'] = {
        'bootout_returncode': bootout.returncode if bootout else None,
        'enable_returncode': enable.returncode if enable else None,
        'bootstrap_returncode': bootstrap.returncode if bootstrap else None,
        'kickstart_returncode': kickstart.returncode if kickstart else None,
        'launchctl_print_returncode': verify.returncode if verify else None,
        'loaded_role_observer': loaded_role_ok,
        'loaded_public_actions_disabled': loaded_public_actions_ok,
        'bootstrap_stderr': bootstrap.stderr.strip() if bootstrap else None,
        'enable_stderr': enable.stderr.strip() if enable else None,
        'kickstart_stderr': kickstart.stderr.strip() if kickstart else None,
        'launchctl_print_stderr': verify.stderr.strip() if verify else None,
        'error': apply_error,
    }

    if not apply_ok:
        rollback_steps = []
        rollback_ok = True
        stop_new = subprocess.run(['launchctl', 'bootout', f'gui/{uid}/{label}'], capture_output=True, text=True)
        rollback_steps.append({'step': 'bootout_new_service', 'returncode': stop_new.returncode})
        try:
            if prior_plist_bytes is None:
                if plist_path.exists():
                    plist_path.unlink()
            else:
                atomic_replace_bytes(plist_path, prior_plist_bytes, prior_plist_mode)
            if state_created and state_path.exists():
                state_path.unlink()
        except Exception as error:
            rollback_ok = False
            rollback_steps.append({'step': 'restore_files', 'error': str(error)})

        if prior_disabled is True or (
            prior_disabled is None and prior_plist_bytes is None and not prior_service_loaded
        ):
            restore_override = subprocess.run(['launchctl', 'disable', f'gui/{uid}/{label}'], capture_output=True, text=True)
        else:
            restore_override = subprocess.run(['launchctl', 'enable', f'gui/{uid}/{label}'], capture_output=True, text=True)
        rollback_steps.append({'step': 'restore_enable_override', 'returncode': restore_override.returncode})
        rollback_ok = rollback_ok and restore_override.returncode == 0

        if prior_service_loaded and prior_plist_bytes is not None:
            restore_bootstrap = subprocess.run(['launchctl', 'bootstrap', f'gui/{uid}', str(plist_path)], capture_output=True, text=True)
            restore_kickstart = subprocess.run(['launchctl', 'kickstart', '-k', f'gui/{uid}/{label}'], capture_output=True, text=True)
            restore_verify = subprocess.run(['launchctl', 'print', f'gui/{uid}/{label}'], capture_output=True, text=True)
            rollback_steps.extend([
                {'step': 'restore_bootstrap', 'returncode': restore_bootstrap.returncode},
                {'step': 'restore_kickstart', 'returncode': restore_kickstart.returncode},
                {'step': 'restore_verify', 'returncode': restore_verify.returncode},
            ])
            rollback_ok = rollback_ok and all(
                result.returncode == 0
                for result in [restore_bootstrap, restore_kickstart, restore_verify]
            )
        elif prior_service_loaded:
            rollback_ok = False
            rollback_steps.append({
                'step': 'restore_prior_service',
                'error': 'prior service was loaded but no restorable plist existed',
            })
        else:
            absent_verify = subprocess.run(['launchctl', 'print', f'gui/{uid}/{label}'], capture_output=True, text=True)
            rollback_steps.append({'step': 'verify_new_service_absent', 'returncode': absent_verify.returncode})
            rollback_ok = rollback_ok and absent_verify.returncode != 0
        report['rollback'] = {'attempted': True, 'ok': rollback_ok, 'steps': rollback_steps}
        report['actions'].append('LaunchAgent apply failed validation; the prior plist/service state was restored.')
    else:
        report['actions'].append('Applied the observer-only LaunchAgent plist and verified the loaded service.')

    report['checks']['launchctl_service_after_apply'] = {
        'ok': apply_ok,
        'loaded': bool(verify and verify.returncode == 0),
        'label': label,
        'runtime_role': 'observer' if loaded_role_ok else None,
        'public_actions': '0' if loaded_public_actions_ok else None,
    }
elif apply_fix:
    report['applied_fix'] = {
        'skipped': True,
        'reason': 'apply_preflight_failed',
        'failed_checks': [name for name, ok in preflight_checks.items() if not ok],
    }

if apply_fix:
    post_apply_runtime_ok = (
        preflight_ok and
        state_path.exists()
    )
    report['ok'] = apply_ok and post_apply_runtime_ok
else:
    report['ok'] = not needs_fix and bool(launchctl_info.get('ok'))
print(json.dumps(report, indent=2))
sys.exit(0 if report['ok'] else 2)
PY
