"""呼び出しの回数の制限（429）を、偽のAPIに足す。"""

from itertools import count

import httpx


def limit(router, *, every: int = 3, retry_after: str = "10") -> list[str]:
    """`router` の全経路を合わせて `every` 回に1回、429 を返す。断った要求のパスの列を返す。"""
    numbers = count(1)
    refused: list[str] = []

    def limited(answer):
        def respond(request):
            if next(numbers) % every == 0:
                refused.append(request.url.path)
                return httpx.Response(
                    429,
                    headers={"Retry-After": retry_after},
                    json={"error": {"code": "RATE_LIMIT_EXCEEDED", "message": "slow down"}},
                )
            return answer(request)

        return respond

    for route in router.routes:
        fixed = route.return_value
        route.side_effect = limited(
            route.side_effect
            or (lambda _, fixed=fixed: httpx.Response(fixed.status_code, content=fixed.content))
        )
    return refused
