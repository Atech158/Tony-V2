"""Fetch the fixed official model for development/packaging, never at app runtime."""
import hashlib
import io
from pathlib import Path
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
NAME = 'vosk-model-small-en-us-0.15'
SHA256 = '30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498'
destination = ROOT / 'backend' / 'models'
if (destination / NAME / 'am' / 'final.mdl').is_file():
    print('Offline wake model already present.')
else:
    with urllib.request.urlopen('https://alphacephei.com/vosk/models/' + NAME + '.zip', timeout=120) as response:
        data = response.read(45_000_001)
    if len(data) > 45_000_000 or hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError('Official model size/checksum mismatch; refusing extraction.')
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        if sum(i.file_size for i in archive.infolist()) > 100_000_000:
            raise ValueError('Model expands beyond expected size.')
        for entry in archive.infolist():
            path = Path(entry.filename)
            if path.is_absolute() or '..' in path.parts or path.parts[0] != NAME or (entry.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError('Unsafe model archive path.')
        archive.extractall(destination)
    print('Official offline wake model downloaded and checksum verified.')
