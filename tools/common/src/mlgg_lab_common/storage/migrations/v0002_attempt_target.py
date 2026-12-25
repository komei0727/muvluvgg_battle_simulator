"""保存形式2: 要求ごとに、送った接続先（名前とURL）を残す。

この形式より前の要求には接続先の記録が無いので、`NULL` のまま残す。
"""

SQL = """
ALTER TABLE attempts ADD COLUMN target_name TEXT;
ALTER TABLE attempts ADD COLUMN base_url TEXT;
"""
