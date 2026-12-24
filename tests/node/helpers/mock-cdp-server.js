"use strict";

const crypto = require("crypto");
const http = require("http");

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeWsFrame(payloadBuf, opcode = 0x1) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function tryDecodeWsFrame(buf) {
  if (buf.length < 2) return null;
  const byte0 = buf[0];
  const byte1 = buf[1];
  const opcode = byte0 & 0x0f;
  const masked = (byte1 & 0x80) !== 0;
  let payloadLen = byte1 & 0x7f;
  let offset = 2;

  if (payloadLen === 126) {
    if (buf.length < 4) return null;
    payloadLen = buf.readUInt16BE(2);
    offset = 4;
  } else if (payloadLen === 127) {
    if (buf.length < 10) return null;
    const bigLen = buf.readBigUInt64BE(2);
    if (bigLen > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("WebSocket frame too large");
    }
    payloadLen = Number(bigLen);
    offset = 10;
  }

  const maskLen = masked ? 4 : 0;
  if (buf.length < offset + maskLen + payloadLen) return null;

  let maskKey = null;
  if (masked) {
    maskKey = buf.subarray(offset, offset + 4);
    offset += 4;
  }

  const payload = Buffer.from(buf.subarray(offset, offset + payloadLen));
  if (masked && maskKey) {
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] ^= maskKey[i % 4];
    }
  }
  const rest = buf.subarray(offset + payloadLen);
  return { opcode, payload, rest };
}

class MockCdpServer {
  constructor(commandHandler) {
    this.commandHandler = commandHandler;
    this.server = null;
    this.port = 0;
    this.socketsByPath = new Map();
    this.allSockets = new Set();
    this.pageUrl = "about:blank";
  }

  _sendJson(socket, obj) {
    if (!socket || socket.destroyed) return;
    socket.write(encodeWsFrame(Buffer.from(JSON.stringify(obj), "utf8"), 0x1));
  }

  sendEvent(targetPath, method, params = {}) {
    const sockets = this.socketsByPath.get(targetPath);
    if (!sockets) return;
    for (const socket of sockets) {
      this._sendJson(socket, { method, params });
    }
  }

  _attachWebSocket(req, socket, head) {
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n",
      ].join("\r\n"),
    );

    const targetPath = (req.url || "/").split("?")[0];
    this.allSockets.add(socket);
    if (!this.socketsByPath.has(targetPath)) {
      this.socketsByPath.set(targetPath, new Set());
    }
    this.socketsByPath.get(targetPath).add(socket);

    const cleanup = () => {
      this.allSockets.delete(socket);
      const set = this.socketsByPath.get(targetPath);
      if (set) {
        set.delete(socket);
        if (set.size === 0) this.socketsByPath.delete(targetPath);
      }
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);

    let buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);

    const processBuffer = async () => {
      while (buffer.length > 0) {
        const frame = tryDecodeWsFrame(buffer);
        if (!frame) break;
        buffer = Buffer.from(frame.rest);

        if (frame.opcode === 0x8) {
          // Close frame
          if (!socket.destroyed) {
            socket.write(encodeWsFrame(Buffer.alloc(0), 0x8));
            socket.end();
          }
          break;
        }
        if (frame.opcode === 0x9) {
          // Ping -> Pong
          if (!socket.destroyed) {
            socket.write(encodeWsFrame(frame.payload, 0xa));
          }
          continue;
        }
        if (frame.opcode !== 0x1) continue;

        let msg;
        try {
          msg = JSON.parse(frame.payload.toString("utf8"));
        } catch {
          continue;
        }
        if (!msg || !msg.id) continue;
        try {
          const result = await this.commandHandler({
            targetPath,
            method: msg.method,
            params: msg.params || {},
            server: this,
          });
          this._sendJson(socket, { id: msg.id, result: result === undefined ? {} : result });
        } catch (err) {
          this._sendJson(socket, {
            id: msg.id,
            error: { code: -32000, message: err ? err.message : "mock_error" },
          });
        }
      }
    };

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      processBuffer().catch(() => {});
    });

    if (buffer.length > 0) {
      processBuffer().catch(() => {});
    }
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => {
        const reqUrl = (req.url || "/").split("?")[0];
        res.setHeader("Content-Type", "application/json");
        if (reqUrl === "/json/version") {
          res.end(
            JSON.stringify({
              Browser: "MockChrome/1.0",
              webSocketDebuggerUrl: `ws://127.0.0.1:${this.port}/devtools/browser`,
            }),
          );
          return;
        }
        if (reqUrl === "/json/list") {
          res.end(
            JSON.stringify([
              {
                id: "page-1",
                type: "page",
                title: "Mock CNKI Tab",
                url: this.pageUrl,
                webSocketDebuggerUrl: `ws://127.0.0.1:${this.port}/devtools/page/1`,
              },
            ]),
          );
          return;
        }
        if (reqUrl === "/json/new") {
          res.end(
            JSON.stringify({
              id: "page-1",
              type: "page",
              title: "Mock CNKI Tab",
              url: "about:blank",
              webSocketDebuggerUrl: `ws://127.0.0.1:${this.port}/devtools/page/1`,
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "not_found" }));
      });

      this.server.on("upgrade", (req, socket, head) => this._attachWebSocket(req, socket, head));
      this.server.on("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        const addr = this.server.address();
        this.port = addr.port;
        resolve({ port: this.port, close: () => this.close() });
      });
    });
  }

  close() {
    for (const socket of this.allSockets) {
      try { socket.destroy(); } catch { /* ignore */ }
    }
    this.allSockets.clear();
    this.socketsByPath.clear();
    if (!this.server) return Promise.resolve();
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      this.server = null;
    });
  }
}

module.exports = { MockCdpServer };
