import { constants as zlibConstants } from "node:zlib";
import type { FastifyInstance } from "fastify";
import fastifyCompress from "@fastify/compress";

/** `11_インフラストラクチャ設計.md`「圧縮担当と閾値」。byte数で比べ、これ未満は圧縮しない。 */
export const COMPRESSION_THRESHOLD_BYTES = 1_024;

/**
 * Brotliの既定品質（11）は最大応答で実行期限を使い切るほど遅い。4はgzipの既定（6）より
 * 速く、かつ小さくなる（実測値は`docs/運用手順.md`「確定の根拠」）。
 */
const BROTLI_QUALITY = 4;

/**
 * 応答の圧縮（`11_インフラストラクチャ設計.md`「圧縮」）。プラグインはrouteの定義時に
 * フックを足すため、routeの登録より前に呼ぶ。
 */
export async function registerCompression(app: FastifyInstance): Promise<void> {
  // プラグインは圧縮した応答にしか`Vary`を付けない。無圧縮の応答と304にも付けないと、
  // cacheが無圧縮の本文を、符号化を求める別の要求へ使い回せてしまう（RFC 9110 §12.5.5）。
  app.addHook("onRequest", (_request, reply, done) => {
    reply.header("Vary", "Accept-Encoding");
    done();
  });

  await app.register(fastifyCompress, {
    // 並び順は、クライアントの優先度が同じときにサーバーが選ぶ順。
    encodings: ["br", "gzip", "identity"],
    threshold: COMPRESSION_THRESHOLD_BYTES,
    brotliOptions: { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY } },
    // 要求の本文は展開しない。小さな圧縮データから`bodyLimit`を超えて膨らむ本文を受け付けない。
    globalDecompression: false,
  });
}
