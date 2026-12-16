import https from "node:https";
import { Readable } from "node:stream";

// The registered suite and the store construct the approved URLs and headers.
// A replayable fetch body can cause an invisible retry on HTTP 421. Issue
// exactly one HTTP/1.1 request on its own connection, with no redirect logic.
export async function requestOnce(url, init) {
  const failure = () => new Error("RF20_TRANSPORT_FAILED");
  try {
    const { signal, method, body } = init;
    if (!(url instanceof URL) || url.protocol !== "https:" || url.username || url.password ||
        url.port || url.hash || init.redirect !== "error" || !(signal instanceof AbortSignal) ||
        !["GET", "POST", "PUT", "PATCH"].includes(method) ||
        (method === "GET" ? body !== undefined : body !== undefined &&
          typeof body !== "string" && !Buffer.isBuffer(body))) throw failure();
    signal.throwIfAborted();
    const headers = new Headers(init.headers);
    if (["host", "content-length", "transfer-encoding", "connection", "upgrade", "expect"]
      .some(key => headers.has(key))) throw failure();
    if (body !== undefined) headers.set("content-length", String(Buffer.byteLength(body)));
    headers.set("accept-encoding", "identity");
    if (init.cache === "no-store") headers.set("cache-control", "no-cache");

    return await new Promise((resolve, reject) => {
      const req = https.request(url, {
        method, signal, agent: false, headers: Object.fromEntries(headers),
      }, message => {
        try {
          // Every remote dependency of this suite requires an exact 200.
          // Never buffer arbitrary error payloads, follow redirects or retry.
          if (message.statusCode !== 200 ||
              (message.headers["content-encoding"] || "identity").toLowerCase() !== "identity") throw failure();
          const responseHeaders = new Headers();
          for (let i = 0; i < message.rawHeaders.length; i += 2) {
            responseHeaders.append(message.rawHeaders[i], message.rawHeaders[i + 1]);
          }
          const response = new Response(Readable.toWeb(message), { status: 200, headers: responseHeaders });
          Object.defineProperty(response, "url", { value: url.href });
          resolve(response);
        } catch {
          message.destroy();
          reject(failure());
        }
      });
      req.once("error", () => reject(failure()));
      req.end(body);
    });
  } catch {
    // Network errors can contain signed URLs and other protected data.
    throw failure();
  }
}
