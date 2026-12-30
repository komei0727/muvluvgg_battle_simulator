/**
 * `wrangler dev`の引数。
 *
 * ポートはすべて`0`にし、`wrangler`自身に空きを選ばせる。こちらで空きを調べて渡すと、
 * `wrangler`が使い始めるまでに別の処理が同じ番号を取ることがある。`--inspector-port`も、
 * 省くと固定の番号から探すため指定する。
 */
export function wranglerDevArgs({ apiOrigin }) {
  // prettier-ignore
  return ["dev", "--ip", "127.0.0.1", "--port", "0", "--inspector-port", "0",
    "--var", `API_ORIGIN:${apiOrigin}`];
}

/** `wrangler dev`の出力から、待ち受けているURLを読む。まだ出ていなければ`undefined`。 */
export function readyUrl(log) {
  // eslint-disable-next-line no-control-regex -- 端末の色指定を除く
  const text = log.replace(/\u001b\[[0-9;]*m/g, "");
  return /Ready on (http:\/\/\S+)\r?\n/.exec(text)?.[1];
}
