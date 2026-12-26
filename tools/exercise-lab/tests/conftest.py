import json

import pytest
import respx

from combined import CATALOG_BODY
from combined_search import FORMATIONS, PLAYER_DATA, URL, write_formation
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from stat_search_engine import fake_api


@pytest.fixture
def api():
    """ギア案のコマンド用の偽のAPI。自前の `api` を持つテストファイルではそちらが優先される。"""
    with fake_api() as router:
        yield router


@pytest.fixture
def workspace(tmp_path):
    """複合戦術演習の起点の編成・手持ちデータと、Catalog だけを返す偽のAPI。"""
    (tmp_path / "formations").mkdir()
    for name, body in FORMATIONS.items():
        write_formation(tmp_path, name, body)
    (tmp_path / "player-data.json").write_text(json.dumps(PLAYER_DATA), encoding="utf-8")
    with respx.mock:
        respx.get(URL + CATALOG_PATH).respond(200, json=CATALOG_BODY)
        yield tmp_path
