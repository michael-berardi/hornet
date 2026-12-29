import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const HORNET_BIN = new URL("../dist/Hornet.app/Contents/MacOS/hornet", import.meta.url).pathname;

function encodeWsText(str) {
  const payload = Buffer.from(str, "utf8");
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const hdr = Buffer.alloc(4);
  hdr[0] = 0x81;
  hdr[1] = 126;
  hdr.writeUInt16BE(payload.length, 2);
  return Buffer.concat([hdr, payload]);
}

function decodeWsFrame(buf) {
  if (buf.length < 2) return null;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    len = buf.readUInt16BE(2);
    offset = 4;
  }
  const mask = masked ? buf.subarray(offset, offset + 4) : null;
  if (masked) offset += 4;
  if (buf.length < offset + len) return null;
  const data = Buffer.from(buf.subarray(offset, offset + len));
  if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
  return { opcode, data };
}

const VALID_BYTES = Buffer.from("hornet-verified-media-payload");
const VALID_SHA = crypto.createHash("sha256").update(VALID_BYTES).digest("hex");
const WRONG_SHA = "f".repeat(64);

const server = http.createServer((req, res) => {
  if (req.headers.accept === "application/nostr+json") {
    res.writeHead(200, { "content-type": "application/nostr+json" });
    res.end(
      JSON.stringify({
        name: "Hornet E2E Loopback Relay",
        supported_nips: [1, 9, 10, 11, 29, 42, 44, 50, 98],
      }),
    );
    return;
  }
  if (req.method === "PUT" && req.url === "/upload") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const actualSha = crypto.createHash("sha256").update(body).digest("hex");
      const hdrSha = String(req.headers["x-sha-256"] || "").toLowerCase();
      const auth = String(req.headers.authorization || "");
      if (!auth.startsWith("Nostr ") || hdrSha !== actualSha) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "authentication failed" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          url: `http://127.0.0.1:${server.address().port}/media/${actualSha}.png`,
          sha256: actualSha,
          type: String(req.headers["content-type"] || "image/png"),
          size: body.length,
          dim: "1x1"
        })
      );
    });
    return;
  }
  if (req.url === `/media/${VALID_SHA}`) {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(VALID_BYTES);
    return;
  }
  if (req.url === `/media/${WRONG_SHA}`) {
    // Serves bytes that do NOT match WRONG_SHA -> Hornet must reject!
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("tampered-bytes");
    return;
  }
  if (req.url === `/media/redirect-${VALID_SHA}`) {
    // Cross-origin redirect -> Hornet must block!
    res.writeHead(302, { Location: "https://example.com/evil.png" });
    res.end();
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, path: req.url }));
});

server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  // RFC 6455 Sec-WebSocket-Accept handshake requires SHA-1 by spec (test fixture only)
  const accept = crypto
    .createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  // Immediately send NIP-42 AUTH challenge
  socket.write(encodeWsText(JSON.stringify(["AUTH", "challenge-test-123"])));
  socket.on("data", (chunk) => {
    const f = decodeWsFrame(chunk);
    if (!f) return;
    if (f.opcode === 0x09) {
      socket.write(Buffer.concat([Buffer.from([0x8a, f.data.length]), f.data]));
    } else if (f.opcode === 0x01) {
      const msg = JSON.parse(f.data.toString("utf8"));
      if (msg[0] === "REQ") {
        const subId = msg[1];
        socket.write(encodeWsText(JSON.stringify(["EOSE", subId])));
      }
    }
  });
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const { port } = server.address();

const uploadFixturePath = path.join(os.tmpdir(), `hornet-e2e-upload-${process.pid}.png`);
fs.writeFileSync(
  uploadFixturePath,
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
);

try {
  const { stdout } = await execFileAsync(HORNET_BIN, [
    "--headless",
    "--auto-exit-ms",
    "12000",
    "--eval",
    `
      const base = 'http://127.0.0.1:${port}';
      const nip11 = await window.bezel.invoke('native.relay', { action: 'nip11', relayUrl: 'ws://127.0.0.1:${port}' });

      // 1. WebSocket receives NIP-42 AUTH + EOSE
      const msgs = [];
      let opened = false;
      window.bezel.on('hornet:relay:open', (d) => { if (d.id === 'e2e') opened = true; });
      window.bezel.on('hornet:relay:message', (d) => { if (d.id === 'e2e') msgs.push(JSON.parse(d.data)); });
      await window.bezel.invoke('native.relay', { action: 'connect', id: 'e2e', url: 'ws://127.0.0.1:${port}' });
      for (let i = 0; i < 60 && !opened; i++) await new Promise(r => setTimeout(r, 25));
      await window.bezel.invoke('native.relay', { action: 'send', id: 'e2e', message: JSON.stringify(['REQ', 'sub1', { kinds: [9] }]) });
      for (let i = 0; i < 60 && msgs.length < 2; i++) await new Promise(r => setTimeout(r, 25));
      await window.bezel.invoke('native.relay', { action: 'close', id: 'e2e' });

      // 2. Security regression: path traversal sha256 MUST be rejected
      let traversalRejected = false;
      try {
        await window.bezel.invoke('native.media', {
          action: 'fetch',
          relayHttpUrl: base,
          url: base + '/media/${VALID_SHA}',
          sha256: '../../../../' + 'a'.repeat(44) + '/.zshenv'
        });
      } catch (e) {
        traversalRejected = /invalid media sha-256/i.test(String(e));
      }

      // 3. Security regression: tampered bytes (SHA mismatch) MUST be rejected
      let mismatchRejected = false;
      try {
        await window.bezel.invoke('native.media', {
          action: 'fetch',
          relayHttpUrl: base,
          url: base + '/media/${WRONG_SHA}',
          sha256: '${WRONG_SHA}'
        });
      } catch (e) {
        mismatchRejected = /sha-256 verification failed/i.test(String(e));
      }

      // 4. Security regression: cross-origin redirect MUST be blocked
      let redirectBlocked = false;
      try {
        await window.bezel.invoke('native.media', {
          action: 'fetch',
          relayHttpUrl: base,
          url: base + '/media/redirect-${VALID_SHA}',
          sha256: '${VALID_SHA}'
        });
      } catch (e) {
        redirectBlocked = true;
      }

      // 5. Security regression: disallowed agent binary MUST be rejected
      let agentBlocked = false;
      try {
        await window.bezel.invoke('native.agents', { action: 'spawn', command: '/bin/sh' });
      } catch (e) {
        agentBlocked = /disallowed/i.test(String(e));
      }

      // 6. Valid SHA-256 media fetch succeeds & verifies bytes
      const okMedia = await window.bezel.invoke('native.media', {
        action: 'fetch',
        relayHttpUrl: base,
        url: base + '/media/${VALID_SHA}',
        sha256: '${VALID_SHA}'
      });

      // 7. Real WebKit Worker isolation probe: plugin realm CANNOT see bezel, webkit, or window
      const probeSrc = "export function apply(ctx) { ctx.notify('probe:' + typeof globalThis.bezel + ':' + typeof globalThis.webkit + ':' + typeof globalThis.window); }";
      const pluginBlob = new Blob([probeSrc], { type: 'text/javascript' });
      const pluginUrl = URL.createObjectURL(pluginBlob);
      const harnessSrc = 'const pUrl = ' + JSON.stringify(pluginUrl) + '; (async () => { const m = await import(pUrl); m.apply({ notify(msg) { self.postMessage({ msg, isolated: typeof globalThis.bezel === "undefined" && typeof globalThis.webkit === "undefined" && typeof globalThis.window === "undefined" }); } }); })();';
      const harnessUrl = URL.createObjectURL(new Blob([harnessSrc], { type: 'text/javascript' }));
      const workerProbe = await new Promise((resolve, reject) => {
        const w = new Worker(harnessUrl, { type: 'module' });
        const t = setTimeout(() => { w.terminate(); reject(new Error('worker timeout')); }, 3000);
        w.onmessage = (ev) => { clearTimeout(t); w.terminate(); URL.revokeObjectURL(harnessUrl); URL.revokeObjectURL(pluginUrl); resolve(ev.data); };
        w.onerror = (e) => { clearTimeout(t); w.terminate(); reject(new Error(e.message || 'worker error')); };
      });

      // 8. Real allowlisted PTY spawn + clean kill
      let ptyExited = false;
      window.bezel.on('hornet:pty:exit', (d) => { if (d.id === 'e2e-pty') ptyExited = true; });
      const pty = await window.bezel.invoke('native.agents', { action: 'spawn', id: 'e2e-pty', command: 'zsh', cols: 80, rows: 24 });
      await new Promise(r => setTimeout(r, 150));
      await window.bezel.invoke('native.agents', { action: 'kill', id: 'e2e-pty' });
      for (let i = 0; i < 40 && !ptyExited; i++) await new Promise(r => setTimeout(r, 50));

      // 8b. Blossom PUT /upload via native.media.uploadPath (Finder drag-drop path)
      const uploaded = await window.bezel.invoke('native.media', {
        action: 'uploadPath',
        relayHttpUrl: base,
        path: '${uploadFixturePath}'
      });

      // 9. Built-in plugin list includes builtin:true
      const plist = await window.bezel.invoke('native.plugins', { action: 'list' });
      const builtinOk = plist.plugins.some(p => p.id === 'hornet.sidebar-order' && p.builtin === true);

      return {
        origin: location.origin,
        workerIsolated: workerProbe.isolated,
        workerMsg: workerProbe.msg,
        ptySpawned: pty.pid > 0,
        ptyExited,
        builtinOk,
        nip11Name: nip11.name,
        opened,
        msgTypes: msgs.map(m => m[0]),
        traversalRejected,
        mismatchRejected,
        redirectBlocked,
        agentBlocked,
        validMediaSize: okMedia.size,
        uploadedSize: uploaded.size,
        uploadedMime: uploaded.mimeType,
        uploadedDim: uploaded.dim,
        uploadedPreview: Boolean(uploaded.previewDataUrl && uploaded.previewDataUrl.startsWith('data:image/png;base64,'))
      };
    `,
  ]);
  const res = JSON.parse(stdout.trim());
  assert.equal(res.origin, "bezel://hornet");
  assert.equal(res.nip11Name, "Hornet E2E Loopback Relay");
  assert.equal(res.opened, true);
  assert.ok(res.msgTypes.includes("AUTH"), "Expected NIP-42 AUTH frame");
  assert.ok(res.msgTypes.includes("EOSE"), "Expected EOSE frame");
  assert.equal(res.traversalRejected, true, "Path traversal sha256 must be rejected");
  assert.equal(res.mismatchRejected, true, "SHA-256 mismatch must be rejected");
  assert.equal(res.redirectBlocked, true, "Cross-origin redirect must be blocked");
  assert.equal(res.agentBlocked, true, "Disallowed agent command must be rejected");
  assert.equal(res.validMediaSize, VALID_BYTES.length);
  assert.equal(res.workerIsolated, true, 'Plugin worker must have zero access to bezel/webkit/window');
  assert.equal(res.workerMsg, 'probe:undefined:undefined:undefined');
  assert.equal(res.ptySpawned, true, 'Allowlisted zsh PTY must spawn');
  assert.equal(res.ptyExited, true, 'PTY kill must terminate interactive zsh cleanly');
  assert.equal(res.builtinOk, true, 'Built-in plugin must report builtin:true');
  assert.equal(res.uploadedSize, 70, 'Blossom uploadPath must upload exact PNG byte length');
  assert.equal(res.uploadedMime, 'image/png', 'Blossom uploadPath must infer image/png');
  assert.equal(res.uploadedDim, '1x1', 'Blossom uploadPath must preserve dim from relay');
  assert.equal(res.uploadedPreview, true, 'Blossom uploadPath must return previewDataUrl for images');
  console.log("E2E SECURITY + WS + BLOSSOM PASSED:", JSON.stringify(res));
} finally {
  try { fs.unlinkSync(uploadFixturePath); } catch {}
  server.close();
}
