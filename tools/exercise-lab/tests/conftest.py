import pytest

from stat_search_engine import fake_api


@pytest.fixture
def api():
    """ギア案のコマンド用の偽のAPI。自前の `api` を持つテストファイルではそちらが優先される。"""
    with fake_api() as router:
        yield router
