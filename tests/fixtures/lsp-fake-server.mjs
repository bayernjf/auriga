#!/usr/bin/env node
// Minimal fake LSP server for tests (design 18 §6 AU-86). Speaks the LSP base
// protocol over stdio and publishes synthetic diagnostics based on file text:
// a line containing ERROR_LINE produces an error, WARN_LINE produces a warning.
// Modes (argv[2]): normal | hang-init | hang-diag | crash-edit | ignore-exit | ping-client.
import { appendFileSync, writeFileSync } from "node:fs";

const mode = process.argv[2] ?? "normal";
if (process.env.LSP_FAKE_PID_FILE) {
  writeFileSync(process.env.LSP_FAKE_PID_FILE, String(process.pid), "utf8");
}
if (mode === "exit-now") process.exit(2);

let buffer = Buffer.alloc(0);
const docs = new Map();

function send(message) {
  const body = JSON.stringify(message);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
}

function publish(uri, text) {
  const diagnostics = [];
  text.split("\n").forEach((line, index) => {
    if (line.includes("ERROR_LINE")) {
      diagnostics.push({
        range: { start: { line: index, character: 0 }, end: { line: index, character: 1 } },
        severity: 1,
        source: "fake-lsp",
        message: "Type 'string' is not assignable to type 'number'.",
      });
    }
    if (line.includes("WARN_LINE")) {
      diagnostics.push({
        range: { start: { line: index, character: 4 }, end: { line: index, character: 8 } },
        severity: 2,
        source: "fake-lsp",
        message: "unused variable",
      });
    }
  });
  send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics } });
}

function handle(message) {
  if (message.id !== undefined && message.method === undefined) {
    // Response to a server→client request.
    if (mode === "ping-client" && process.env.LSP_FAKE_LOG) {
      appendFileSync(process.env.LSP_FAKE_LOG, `${JSON.stringify({ id: message.id, result: message.result })}\n`);
    }
    return;
  }
  const { id, method, params } = message;
  if (method === "initialize") {
    if (mode === "hang-init") return;
    send({ jsonrpc: "2.0", id, result: { capabilities: { textDocumentSync: 1 } } });
    return;
  }
  if (method === "initialized") {
    if (mode === "ping-client") {
      // Ask the client for configuration; a client that does not answer leaves
      // this server waiting forever, which the test catches by timeout.
      send({
        jsonrpc: "2.0",
        id: 9001,
        method: "workspace/configuration",
        params: { items: [{ section: "fake" }] },
      });
    }
    return;
  }
  if (method === "textDocument/didOpen" || method === "textDocument/didChange") {
    const uri = params.textDocument.uri;
    const text =
      method === "textDocument/didOpen"
        ? params.textDocument.text
        : (params.contentChanges ?? []).map((c) => c.text).join("");
    docs.set(uri, text);
    if (mode === "hang-diag") return;
    if (mode === "crash-edit") process.exit(3);
    publish(uri, text);
    return;
  }
  if (method === "shutdown") {
    send({ jsonrpc: "2.0", id, result: null });
    return;
  }
  if (method === "exit") {
    if (mode === "ignore-exit") return;
    process.exit(0);
  }
  if (id !== undefined && method !== undefined) {
    send({ jsonrpc: "2.0", id, result: null });
  }
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd < 0) return;
    const header = buffer.subarray(0, headerEnd).toString("ascii");
    const match = /content-length:\s*(\d+)/i.exec(header);
    if (!match) {
      buffer = buffer.subarray(headerEnd + 4);
      continue;
    }
    const length = Number(match[1]);
    const total = headerEnd + 4 + length;
    if (buffer.length < total) return;
    const body = buffer.subarray(headerEnd + 4, total).toString("utf8");
    buffer = buffer.subarray(total);
    try {
      handle(JSON.parse(body));
    } catch {
      // ignore malformed test input
    }
  }
});
process.stdin.on("end", () => process.exit(0));