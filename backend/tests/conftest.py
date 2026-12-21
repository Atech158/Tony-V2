import pytest
from tony.storage import Store
from tony.core import Core
@pytest.fixture
def store(tmp_path):
    s=Store(tmp_path/'memory.sqlite3')
    yield s
    s.close()
@pytest.fixture
def core(tmp_path):
    c=Core(tmp_path)
    yield c
    c.store.close()
