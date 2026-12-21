"""Keep the release signing key in macOS Keychain, never in the repository.

--read-private is internal to package.mjs: its stdout is captured, never logged.
"""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import keyring
from keyring.backends.macOS import Keyring

ROOT=Path(__file__).resolve().parents[1]
SERVICE='app.tony.release-signing'
ACCOUNT='updater-ed25519-v1'
keyring.set_keyring(Keyring())
stored=keyring.get_password(SERVICE,ACCOUNT)
if not stored:
    if '--read-private' in sys.argv:
        raise RuntimeError('Initialize the update signing key first.')
    with tempfile.TemporaryDirectory(prefix='tony-update-key-') as directory:
        path=Path(directory)/'release.key'
        subprocess.run([str(ROOT/'node_modules/.bin/tauri'),'signer','generate','--ci','--password','','--write-keys',str(path)],check=True,capture_output=True)
        pair={'private':path.read_text().strip(),'public':Path(str(path)+'.pub').read_text().strip()}
        keyring.set_password(SERVICE,ACCOUNT,json.dumps(pair))
        stored=keyring.get_password(SERVICE,ACCOUNT)
        if not stored or json.loads(stored)!=pair:raise RuntimeError('Signing key Keychain round trip failed.')
pair=json.loads(stored)
if '--read-private' in sys.argv:
    sys.stdout.write(pair['private'])
else:
    public=ROOT/'apps/desktop/src-tauri/updater-public-key.txt'
    if public.exists() and public.read_text().strip()!=pair['public']:
        raise RuntimeError('Existing public key differs; refusing to rotate the release key.')
    public.write_text(pair['public']+'\n')
    print('Update signing key is stored in macOS Keychain. Public verification key is ready.')
