// Fake JSON-RPC engine for supervisor unit tests (run with node).
// Methods: echo, boom (error), inspect (env+argv), crash (exit 3), jobs.resume_all.
// Env FAKE_LOG: file that records each received method name. FAKE_EXIT_NOW=1: exit at once.
const fs = require("node:fs");
const readline = require("node:readline");
if (process.env.FAKE_EXIT_NOW === "1") process.exit(2);
const log = (m) => process.env.FAKE_LOG && fs.appendFileSync(process.env.FAKE_LOG, m + "\n");
log("START");
if (process.env.FAKE_NONJSON === "1") process.stdout.write("hello not json\n");
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  log(msg.method);
  if (msg.method === "crash") process.exit(3);
  if (msg.method === "leak") {
    // a grandchild inherits our stdout, then we exit: the pipe stays open after exit
    require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{},3000)"], { stdio: ["ignore", "inherit", "ignore"], windowsHide: true });
    setTimeout(() => process.exit(4), 100);
    return;
  }
  if (msg.method === "flood") return process.stdout.write("x".repeat(5000));
  if (msg.id === undefined || msg.method === "hang") return;
  if (msg.method === "jobs.resume_all" && process.env.FAKE_RESUME_ERROR === "1")
    return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "resume broke", data: { type: "OSError" } } });
  if (msg.method === "boom")
    return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "bad", data: { type: "ValueError" } } });
  if (msg.method === "inspect")
    return send({ jsonrpc: "2.0", id: msg.id, result: { env: process.env, argv: process.argv, params: msg.params } });
  if (msg.method === "notify") send({ jsonrpc: "2.0", method: "job.progress", params: { n: 1 } });
  send({ jsonrpc: "2.0", id: msg.id, result: msg.method === "jobs.resume_all" ? { resumed: 0 } : { echo: msg.params ?? null } });
});
