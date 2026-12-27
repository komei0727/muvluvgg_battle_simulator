import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { toBattleSimulationCatalogResponseBody } from "../../../application/catalog/battle-simulation-catalog-response-mapper.js";
import type { BattleSimulationCatalogResult } from "../../../application/catalog/get-battle-simulation-catalog-use-case.js";
import { battleSimulationCatalogResponseSchema } from "../schemas/catalog/catalog-schema.js";
import { errorResponseSchema } from "../schemas/error/error-schema.js";
import { toOpaqueEntityTag, matchesIfNoneMatch } from "../protocol/etag/etag.js";

export const BATTLE_SIMULATION_CATALOG_PATH = "/api/v1/battle-simulation-catalog";

/**
 * `GetBattleSimulationCatalogUseCase`（`09_アプリケーション設計.md`）向けの
 * 最小port。`SimulateBattleUseCasePort`と同じ理由でapplication層の型だけに
 * 依存する。読み込み済みread modelを返すだけの同期呼び出しであるため、
 * `SimulateBattleUseCasePort`と異なり`Promise`を返さない
 * （`11_インフラストラクチャ設計.md`「Catalog一覧read modelを起動時に1回だけ
 * 構築する」— ハンドラーは既に構築済みのResultを読むだけでよい）。
 */
export interface GetBattleSimulationCatalogUseCasePort {
  execute(): BattleSimulationCatalogResult;
}

/**
 * `GET /api/v1/battle-simulation-catalog`にはbody検証がなく、事前検証由来の
 * エラー（400/413/415/422/429/503/504）が起こり得ない。共通`onRequest`フックの
 * アクセスキー判定（401）と`Accept`判定（406）、共通エラーハンドラーの予期しない
 * 例外（500）だけを文書化する。
 */
const CATALOG_ERROR_RESPONSES = {
  401: errorResponseSchema,
  406: errorResponseSchema,
  500: errorResponseSchema,
} as const;

export function registerCatalogRoute(
  app: FastifyInstance,
  catalogUseCase: GetBattleSimulationCatalogUseCasePort,
): void {
  app.get(
    BATTLE_SIMULATION_CATALOG_PATH,
    {
      schema: {
        response: { 200: battleSimulationCatalogResponseSchema, ...CATALOG_ERROR_RESPONSES },
      },
    },
    (request: FastifyRequest, reply: FastifyReply) => {
      // `11_インフラストラクチャ設計.md`「`GET /api/v1/battle-simulation-catalog`
      // のハンドラーは次だけを行う」: 起動時に構築済みのResultを参照し、
      // ETag比較で200/304を出し分けるだけ——Catalogファイルの読み込みや
      // projectionをリクエストごとに作り直さない。
      const result = catalogUseCase.execute();
      // ETagは`catalogRevision`単独ではなくread model全体の版
      // （`representationRevision`）から導出する——ギア効果表はCatalogファイルでは
      // なくコード定数であり、表だけを変えたデプロイでETagが据え置かれると
      // `If-None-Match`が一致し続けて古い表がクライアントに残るため
      // （`10_API設計.md`「ETag」）。
      const opaqueTag = toOpaqueEntityTag(result.representationRevision);
      // 弱いETagにする。圧縮の有無や方式で本文のbyte列が変わるため、全ての符号化で共有する
      // 値は強いETagにできない（RFC 9110 §8.8.1）。符号化ごとに値を分けると、304が返す
      // ETagとクライアントが持つETagが食い違い得る。
      const etag = `W/"${opaqueTag}"`;
      reply.header("ETag", etag);
      if (matchesIfNoneMatch(request.headers["if-none-match"], opaqueTag)) {
        // `10_API設計.md`「304では送らない」: Content-Typeを含む本文関連
        // ヘッダーを付けず、空bodyで返す。
        void reply.code(304).send();
        return;
      }
      void reply.code(200).send(toBattleSimulationCatalogResponseBody(result));
    },
  );
}
