import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

/**
 * 圧縮を解かず、リダイレクトも追わずに応答を受け取る（`fetch`は自動で解凍するため使わない）。
 *
 * `timeoutMs`は、本文を受け取り終えるまでの全体の期限。応答が途中で止まったときに待ち続けると、
 * デプロイのjobが終わらず、同じ待ち行列の次のデプロイとrollbackも始まらない。
 */
export function send(url, { method = "GET", headers = {}, body, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, rejectWith) => {
    const signal = AbortSignal.timeout(timeoutMs);
    const reject = (error) =>
      rejectWith(signal.aborted ? new Error(`no complete response within ${timeoutMs} ms`) : error);
    const start = url.startsWith("https:") ? httpsRequest : httpRequest;
    const request = start(url, { method, headers, signal }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        if (!response.complete) {
          reject(new Error("the response was cut off"));
          return;
        }
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks),
        });
      });
    });
    request.on("error", reject);
    request.end(body);
  });
}
