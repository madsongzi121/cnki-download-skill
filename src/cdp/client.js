"use strict";

class CdpSession {
  constructor(wsUrl, { defaultTimeoutMs = 30000 } = {}) {
    this.wsUrl = wsUrl;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
    this.socket = null;
    this.closed = false;
  }

  _rejectAllPending(reason) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    this.pending.clear();
  }

  async connect() {
    if (typeof globalThis.WebSocket !== "function") {
      throw new Error("Global WebSocket is unavailable. Use Node.js >= 20.");
    }
    this.socket = new globalThis.WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out connecting CDP WebSocket: ${this.wsUrl}`)), this.defaultTimeoutMs);
      this.socket.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      this.socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error(`Failed connecting CDP WebSocket: ${this.wsUrl}`));
        },
        { once: true },
      );
    });

    this.socket.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.method) {
        const handlers = this.eventHandlers.get(message.method);
        if (handlers) {
          for (const handler of handlers) {
            try {
              handler(message.params || {});
            } catch {
              // ignore handler exception to keep event loop alive
            }
          }
        }
        return;
      }
      if (!message.id) return;
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) {
        entry.reject(new Error(`CDP error (${entry.method}): ${JSON.stringify(message.error)}`));
      } else {
        entry.resolve(message.result);
      }
    });

    this.socket.addEventListener("close", () => {
      this.closed = true;
      this._rejectAllPending("CDP WebSocket closed.");
    });
  }

  async send(method, params = {}, timeoutMs = this.defaultTimeoutMs) {
    if (!this.socket || this.closed) {
      throw new Error(`CDP session is not connected (calling ${method}).`);
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      this.socket.send(payload);
    });
  }

  on(method, handler) {
    if (!this.eventHandlers.has(method)) {
      this.eventHandlers.set(method, new Set());
    }
    const set = this.eventHandlers.get(method);
    set.add(handler);
    return () => set.delete(handler);
  }

  async close() {
    this.closed = true;
    this._rejectAllPending("CDP session closed by client.");
    if (!this.socket) return;
    try {
      this.socket.close();
    } catch {
      // ignore close errors
    }
  }
}

module.exports = { CdpSession };
