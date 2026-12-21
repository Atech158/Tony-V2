"""Build the pinned upstream CoreAudio deadlock fix locally; no system install."""
import hashlib
import io
from pathlib import Path
import shutil
import subprocess
import sysconfig
import tarfile
import urllib.request

ROOT=Path(__file__).resolve().parents[1]
REVISION='1ca0eeedb678c3cca80f3306c474d69a7a4b5278'
SHA256='70e612eaec7713ba509082a14c14b18b25de7f1137bea6f4d0917405c84a975e'
source=ROOT/'build/vendor/portaudio-1ca0eee'
build=ROOT/'build/portaudio'
if not source.exists():
    with urllib.request.urlopen('https://codeload.github.com/PortAudio/portaudio/tar.gz/1ca0eee',timeout=60) as response:
        data=response.read(2_000_001)
    if len(data)>2_000_000 or hashlib.sha256(data).hexdigest()!=SHA256:
        raise ValueError('PortAudio source checksum mismatch.')
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        for member in archive.getmembers():
            path=Path(member.name)
            if path.is_absolute() or '..' in path.parts or member.issym() or member.islnk() or path.parts[0]!='portaudio-1ca0eee':
                raise ValueError('Unsafe source archive member.')
        archive.extractall(ROOT/'build/vendor',filter='data')
subprocess.run(['cmake','-S',str(source),'-B',str(build),'-DCMAKE_BUILD_TYPE=Release','-DCMAKE_OSX_ARCHITECTURES=arm64','-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0','-DPA_BUILD_SHARED_LIBS=ON','-DPA_BUILD_TESTS=OFF','-DPA_BUILD_EXAMPLES=OFF'],check=True)
subprocess.run(['cmake','--build',str(build),'--config','Release','--parallel','2'],check=True)
target=Path(sysconfig.get_path('purelib'))/'_sounddevice_data/portaudio-binaries/libportaudio.dylib'
shutil.copy2(build/'libportaudio.dylib',target)
subprocess.run(['install_name_tool','-id','@rpath/libportaudio.dylib',str(target)],check=True)
subprocess.run(['codesign','--force','--sign','-',str(target)],check=True)
licenses=ROOT/'backend/models';licenses.mkdir(exist_ok=True)
shutil.copy2(source/'LICENSE.txt',licenses/'LICENSE-PORTAUDIO.txt')
(licenses/'PORTAUDIO-REVISION.txt').write_text('PortAudio upstream revision '+REVISION+'\nCoreAudio deadlock fix: https://github.com/PortAudio/portaudio/pull/1175\nSource archive SHA256: '+SHA256+'\nBuilt for macOS arm64, deployment target 12.0, without a system install.\n')
print('Tony-local patched PortAudio installed:',target)
