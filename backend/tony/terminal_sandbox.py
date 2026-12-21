"""macOS kernel sandbox: deny by default, fail closed, never an unsandboxed fallback."""
import sys
from pathlib import Path

BASE = r'''
(version 1)
(deny default)
(allow process-exec)
(allow signal (target self))
(allow sysctl-read)
(allow file-read-metadata)
(allow file-read*
    (literal "/")
    (subpath "/System") (subpath "/usr") (subpath "/bin") (subpath "/sbin")
    (subpath "/opt") (subpath "/Library/Apple") (subpath "/Library/Frameworks")
    (subpath "/Library/Developer") (subpath "/private/var/db/dyld")
    (subpath (param "WORKSPACE")) (subpath (param "SCRATCH"))
    (literal (param "EXECUTABLE"))
    (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random"))
(allow file-write-data (literal "/dev/null"))
'''
PROTECTED = r'''
(deny file-read* file-write*
    (subpath (param "HOME_LIBRARY")) (subpath (param "SSH"))
    (subpath (param "AWS")) (subpath (param "AZURE")) (subpath (param "GNUPG"))
    (subpath (param "CODEX")) (subpath (param "KUBE"))
    (subpath (param "GHCREDENTIALS")) (subpath (param "GCLOUD"))
    (subpath (param "DATABASE")) (subpath (param "DATABASE_WAL")) (subpath (param "DATABASE_SHM"))
    (regex #"(^|/)(\.env[^/]*|[^/]+\.(pem|p12|pfx|key))$"))
'''
WRITE = r'''
(allow process-fork)
(allow file-write* (subpath (param "WORKSPACE")) (subpath (param "SCRATCH")))
'''

def command(argv, root: Path, scratch: Path, database: Path, writable: bool, network: bool):
    sandbox = Path('/usr/bin/sandbox-exec')
    if sys.platform != 'darwin' or not sandbox.is_file():
        raise ValueError('The macOS command sandbox is unavailable. Tony will not run this command unsandboxed.')
    home = Path.home()
    params = {'WORKSPACE': root, 'SCRATCH': scratch, 'EXECUTABLE': argv[0],
              'HOME_LIBRARY': home/'Library', 'SSH': home/'.ssh', 'AWS': home/'.aws',
              'AZURE': home/'.azure', 'GNUPG': home/'.gnupg', 'CODEX': home/'.codex',
              'KUBE': home/'.kube', 'GHCREDENTIALS': home/'.config/gh', 'GCLOUD': home/'.config/gcloud',
              'DATABASE': database, 'DATABASE_WAL': str(database)+'-wal', 'DATABASE_SHM': str(database)+'-shm'}
    args = [str(sandbox)]
    for key, value in params.items():args.extend(['-D', f'{key}={value}'])
    profile = BASE + (WRITE if writable else '') + ('\n(allow network*)\n' if network else '') + PROTECTED
    return [*args, '-p', profile, *argv]
