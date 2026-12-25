import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const hashes = new Map();

function execute([command, key, ...args]) {
  const hash = hashes.get(key);
  switch (command.toUpperCase()) {
    case "HSET": {
      const target = hash || new Map();
      hashes.set(key, target);
      for (let i = 0; i < args.length; i += 2) target.set(args[i], String(args[i + 1]));
      return args.length / 2;
    }
    case "HGET": return hash?.get(args[0]) ?? null;
    case "HGETALL": return hash ? [...hash].flat() : [];
    case "HDEL": return args.filter((f) => hash?.delete(f)).length;
    case "DEL": return hashes.delete(key) ? 1 : 0;
    case "EXISTS": return hash ? 1 : 0;
    case "EXPIRE": return hash ? 1 : 0;
    case "TTL": return hash ? 3600 : -2;
    default: throw new Error(`Unexpected command ${command}`);
  }
}

function encode(value) {
  if (Array.isArray(value)) return value.map(encode);
  return typeof value === "string" ? Buffer.from(value).toString("base64") : value;
}

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const base64 = req.headers["upstash-encoding"] === "base64";
  const reply = (command) => {
    const result = execute(command);
    return { result: base64 ? encode(result) : result };
  };
  const payload = JSON.parse(body);
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(req.url === "/pipeline" ? payload.map(reply) : reply(payload)));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => { server.close(); server.closeAllConnections(); });

delete process.env.KV_REST_API_URL;
const memory = (await import("../lib/db.js?memory")).kv;
process.env.KV_REST_API_URL = `http://127.0.0.1:${server.address().port}`;
process.env.KV_REST_API_TOKEN = "test";
const redis = (await import("../lib/db.js?redis")).kv;

for (const [name, kv] of [["memory", memory], ["redis", redis]]) {
  test(`${name}: values that look like JSON are read back as stored`, async () => {
    const values = {
      number: "12345", object: '{"a": 1}', nullish: "null", bool: "false",
      exponent: "1e10", unicode: 'é "q"\n', empty: "",
    };
    await kv.hset("k", { ...values, createdAt: 1700000000000 });
    assert.deepEqual(await kv.hgetall("k"), { ...values, createdAt: "1700000000000" });
  });

  test(`${name}: missing keys and numeric replies`, async () => {
    assert.equal(await kv.hgetall("missing"), null);
    assert.equal(await kv.hget("missing", "f"), null);
    assert.equal(await kv.exists("missing"), 0);
    await kv.hset("n", { a: "1", b: "2" });
    assert.equal(await kv.exists("n"), 1);
    assert.equal(await kv.expire("n", 3600), 1);
    assert.equal(await kv.ttl("n"), 3600);
    assert.equal(await kv.hdel("n", "a"), 1);
    assert.equal(await kv.del("n"), 1);
  });
}
