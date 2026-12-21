import re
import threading
from functools import wraps
import keyring
from keyring.errors import PasswordDeleteError

SECRET_PATTERN = re.compile(r'(AIza[\w-]{20,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|Bearer\s+\S+|(?:api[_ -]?key|password|access[_ -]?token|secret)\s*[:=]\s*\S+)', re.I)
SENSITIVE_PATTERN = re.compile(r'\b(medical|diagnos|religion|sexual|passport|bank account|credit card)\b', re.I)

def redact(text: str) -> str:
    return SECRET_PATTERN.sub('[REDACTED]', text)

def ensure_memory_safe(text: str):
    if SECRET_PATTERN.search(text):
        raise ValueError('Credentials cannot be saved as memory. Use secure credential settings.')

def credential_lock(method):
    @wraps(method)
    def call(self,*args,**kwargs):
        with self._lock:return method(self,*args,**kwargs)
    return call

class Credentials:
    service = 'app.tony.assistant.v2'
    def __init__(self):
        self._cache = {}
        self._lock = threading.RLock()
    def _check(self):
        backend = keyring.get_keyring()
        # Never use third-party plaintext/file backends.
        if not backend.__class__.__module__.startswith(('keyring.backends.macOS', 'keyring.backends.Windows', 'keyring.backends.SecretService')):
            raise RuntimeError('A supported OS keychain is unavailable; no plaintext fallback is permitted.')
    @credential_lock
    def get(self, name='gemini'):
        if name in self._cache:return self._cache[name]
        self._check()
        value = keyring.get_password(self.service, name)
        if value:self._cache[name] = value
        return value
    @credential_lock
    def configured(self, name='gemini'):
        if name in self._cache:return True
        self._check()
        backend=keyring.get_keyring()
        if backend.__class__.__module__.startswith('keyring.backends.macOS'):
            # Metadata only, with authentication UI explicitly disabled. Startup
            # and status probes must not unlock/read a password as a side effect.
            import ctypes
            from keyring.backends.macOS import api
            release=api._found.CFRelease
            release.argtypes=[ctypes.c_void_p];release.restype=None
            query=api.create_query(kSecClass=api.k_('kSecClassGenericPassword'),kSecMatchLimit=api.k_('kSecMatchLimitOne'),
                kSecAttrService=self.service,kSecAttrAccount=name,kSecReturnAttributes=True,
                kSecUseAuthenticationUI=api.k_('kSecUseAuthenticationUISkip'))
            result=ctypes.c_void_p()
            try:
                status=api.SecItemCopyMatching(query,ctypes.byref(result))
                if status in (api.error.item_not_found,api.error.sec_interaction_not_allowed,api.error.sec_auth_failed):return False
                api.Error.raise_for_status(status)
                return True
            finally:
                if result.value:release(result)
                release(query)
        # Other OS backends are queried only by an explicit settings action.
        return bool(self.get(name))
    @credential_lock
    def set(self, value: str, name='gemini'):
        self._check()
        if not 10 <= len(value) <= 1024:
            raise ValueError('Credential length is invalid.')
        keyring.set_password(self.service, name, value)
        self._cache[name] = value
    @credential_lock
    def delete(self, name='gemini'):
        self._cache.pop(name,None)
        self._check()
        try:
            keyring.delete_password(self.service, name)
        except PasswordDeleteError:
            pass
