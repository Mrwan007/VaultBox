// Self-tests for the local Node backend: crypto primitives, vault file,
// backup format and the full command surface. Run with:
//   node --test server/selftest.mjs      (or: npm run test:server)

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  AAD_DEK,
  AAD_PAYLOAD,
  generateKdf,
  generateRecoveryKey,
  hchacha20,
  openWithKey,
  parseRecoveryKey,
  randomDek,
  sealWithKey,
  unwrapDek,
  wrapDek,
} from "./crypto.mjs";
import { createBackend } from "./app.mjs";
import { SYNC_AAD, deriveAuthKey, deriveSessionKey, pcProofFor, phoneProofFor } from "./lansync.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `vaultbox-${tag}-`));
}

function fakeClipboard() {
  const state = { value: null, writes: 0, clears: 0 };
  return {
    state,
    write: async (t) => {
      state.value = t;
      state.writes += 1;
    },
    read: async () => state.value ?? "",
    clear: async () => {
      state.value = null;
      state.clears += 1;
    },
  };
}

const noDialogs = {
  pickFolder: async () => null,
  pickFile: async () => null,
  pickSave: async () => null,
};

// ---------------------------------------------------------------------------
// Crypto
// ---------------------------------------------------------------------------

test("HChaCha20 matches the draft-irtf-cfrg-xchacha test vector", () => {
  const key = Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex");
  const nonce = Buffer.from("000000090000004a0000000031415927", "hex");
  const out = hchacha20(key, nonce).toString("hex");
  assert.equal(out, "82413b4227b27bfed30e42508a877d73a0f9e4d58a74a853c12ec41326d3ecdc");
});

test("XChaCha20-Poly1305 seal/open roundtrip and tamper detection", () => {
  const key = randomDek();
  const sealed = sealWithKey(key, Buffer.from("hello 保险库"), AAD_PAYLOAD);
  assert.equal(Buffer.from(sealed.nonce, "base64").length, 24);
  const opened = openWithKey(key, sealed, AAD_PAYLOAD);
  assert.equal(opened.toString("utf8"), "hello 保险库");

  // Wrong key, wrong AAD and tampering all fail.
  assert.throws(() => openWithKey(randomDek(), sealed, AAD_PAYLOAD));
  assert.throws(() => openWithKey(key, sealed, AAD_DEK));
  const ct = Buffer.from(sealed.ciphertext, "base64");
  ct[0] ^= 0x01;
  assert.throws(() => openWithKey(key, { ...sealed, ciphertext: ct.toString("base64") }, AAD_PAYLOAD));
  const ct2 = Buffer.from(sealed.ciphertext, "base64");
  ct2[ct2.length - 1] ^= 0x80;
  assert.throws(() => openWithKey(key, { ...sealed, ciphertext: ct2.toString("base64") }, AAD_PAYLOAD));
});

test("recovery key format: 52 Crockford chars in 13 groups, tolerant parser", () => {
  const { display, raw } = generateRecoveryKey();
  assert.match(display, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){12}$/);
  assert.equal(raw.length, 32);
  assert.deepEqual(parseRecoveryKey(display), raw);

  const messy = display.toLowerCase().replace(/-/g, " ").replace(/0/g, "o").replace(/1/g, "l");
  assert.deepEqual(parseRecoveryKey(messy), raw);
  assert.throws(() => parseRecoveryKey(""), /请输入恢复密钥/);
  assert.throws(() => parseRecoveryKey("too-short"), /恢复密钥长度不正确/);
});

test("argon2id + DEK wrap/unwrap", () => {
  const kdf = generateKdf();
  assert.equal(kdf.algo, "argon2id");
  assert.equal(kdf.m_cost, 65536);
  assert.equal(kdf.t_cost, 3);
  assert.equal(kdf.p_cost, 1);
  const dek = randomDek();
  const wrapped = wrapDek(Buffer.from("correct horse battery"), kdf, dek, AAD_DEK);
  assert.deepEqual(unwrapDek(Buffer.from("correct horse battery"), kdf, wrapped, AAD_DEK), dek);
  assert.throws(() => unwrapDek(Buffer.from("wrong password"), kdf, wrapped, AAD_DEK));
});

// ---------------------------------------------------------------------------
// Backend command surface (uses the real production KDF parameters)
// ---------------------------------------------------------------------------

test("vault lifecycle: create, save, lock, unlock, change password, recovery", async () => {
  const dir = tmpDir("lifecycle");
  const clip = fakeClipboard();
  const backend = createBackend({ dataDir: dir, clipboard: clip, dialogs: noDialogs });
  const call = (cmd, args) => backend.invoke(cmd, args);

  assert.equal((await call("vault_status")).exists, false);
  await assert.rejects(() => call("create_vault", { name: "x", password: "short" }), /主密码至少需要 10 个字符/);

  const created = await call("create_vault", { name: "  测试 保险库 ", password: "master-pass-001" });
  assert.equal(created.data.vaultName, "测试 保险库");
  assert.match(created.recoveryKey, /-/);
  assert.ok(fs.existsSync(path.join(dir, "vault.vbx")));
  await assert.rejects(() => call("create_vault", { name: "again", password: "master-pass-002" }), /已存在/);

  // The on-disk envelope must not contain plaintext vault content.
  const raw = fs.readFileSync(path.join(dir, "vault.vbx"), "utf8");
  assert.ok(!raw.includes("测试 保险库"));
  assert.ok(!raw.includes("master-pass-001"));

  // session + save
  let st = await call("session_status");
  assert.equal(st.unlocked, true);
  assert.equal(st.via, "password");
  st.data.items.push({
    id: "item-1",
    title: "Steam 账号",
    username: "u",
    password: "p",
    url: "",
    notes: "",
    categoryId: "cat-games",
    tags: [],
    favorite: false,
    customFields: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    passwordUpdatedAt: "2026-01-01T00:00:00.000Z",
  });
  const saved = await call("save_vault", { data: st.data });
  assert.match(saved.savedAt, /^\d{4}-\d{2}-\d{2}T/);

  await call("lock_vault");
  assert.equal((await call("session_status")).unlocked, false);
  await assert.rejects(() => call("save_vault", { data: st.data }), /已锁定/);
  await assert.rejects(() => call("unlock_vault", { secret: "wrong-password-x", mode: "password" }), /主密码错误，请重试/);
  await assert.rejects(() => call("unlock_vault", { secret: "AAAA-BBBB", mode: "recovery" }), /恢复密钥长度不正确/);
  const wrongRecovery = Array(13).fill("AAAA").join("-");
  await assert.rejects(() => call("unlock_vault", { secret: wrongRecovery, mode: "recovery" }), /恢复密钥不正确，请重试/);

  const data = await call("unlock_vault", { secret: "master-pass-001", mode: "password" });
  assert.equal(data.items[0].title, "Steam 账号");
  assert.equal(data.meta.updatedAt, saved.savedAt);

  // verify_secret
  assert.equal(await call("verify_secret", { secret: "master-pass-001", mode: "password" }), true);
  assert.equal(await call("verify_secret", { secret: "nope-nope-nope", mode: "password" }), false);
  assert.equal(await call("verify_secret", { secret: created.recoveryKey, mode: "recovery" }), true);

  // change password: wrong old password rejected
  await assert.rejects(
    () => call("change_password", { old: "wrong-old-pass", new: "new-master-pass-002", regen: false }),
    /当前主密码不正确/,
  );
  const changed = await call("change_password", { old: "master-pass-001", new: "new-master-pass-002", regen: true });
  assert.ok(changed.recoveryKey && changed.recoveryKey !== created.recoveryKey);

  await call("lock_vault");
  await assert.rejects(() => call("unlock_vault", { secret: "master-pass-001", mode: "password" }), /主密码错误/);
  const data2 = await call("unlock_vault", { secret: "new-master-pass-002", mode: "password" });
  assert.equal(data2.items.length, 1, "DEK is unchanged by password change, items are preserved");

  // old recovery key no longer works, new one does
  await assert.rejects(() => call("unlock_vault", { secret: created.recoveryKey, mode: "recovery" }), /恢复密钥不正确/);
  await call("lock_vault");
  const data3 = await call("unlock_vault", {
    secret: changed.recoveryKey.toLowerCase().replace(/-/g, " "),
    mode: "recovery",
  });
  assert.equal(data3.items.length, 1);
  assert.equal((await call("session_status")).via, "recovery");

  // Recovery-unlocked session can set a new password without the old one.
  const changed2 = await call("change_password", { old: null, new: "third-master-pass-03", regen: false });
  assert.equal(changed2.recoveryKey, null);
  await call("lock_vault");
  await call("unlock_vault", { secret: "third-master-pass-03", mode: "password" });

  // password length is enforced on change
  await assert.rejects(() => call("change_password", { old: "third-master-pass-03", new: "short", regen: false }), /至少需要 10 个字符/);

  backend.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("backup: write, verify, tamper, retention, restore with safety copy, export", async () => {
  const dir = tmpDir("bk-data");
  const bkDir = tmpDir("bk-out");
  const backend = createBackend({ dataDir: dir, clipboard: fakeClipboard(), dialogs: noDialogs });
  const call = (cmd, args) => backend.invoke(cmd, args);

  const created = await call("create_vault", { name: "备份测试", password: "master-pass-001" });
  const data = created.data;
  data.items.push({
    id: "i1",
    title: "游戏账号 A",
    username: "player",
    password: "pw",
    url: "",
    notes: "",
    categoryId: "cat-games",
    tags: [],
    favorite: false,
    customFields: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    passwordUpdatedAt: "2026-01-01T00:00:00.000Z",
  });
  await call("save_vault", { data });

  await assert.rejects(() => call("run_backup", { target: "", retention: 10 }), /请先配置备份文件夹/);
  const summary = await call("run_backup", { target: bkDir, retention: 10 });
  assert.equal(summary.verified, true);
  assert.equal(summary.itemCount, 1);
  assert.match(path.basename(summary.file), /^VaultBox_备份测试_\d{8}-\d{6}\.vaultbox$/);

  const listed = await call("list_backups", { target: bkDir });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, path.basename(summary.file));

  // verify / read with password and recovery key
  const v = await call("verify_backup", { file: summary.file, secret: "master-pass-001", mode: "password" });
  assert.equal(v.ok, true);
  assert.equal(v.vaultName, "备份测试");
  assert.equal(v.itemCount, 1);
  const rd = await call("read_backup", { file: summary.file, secret: created.recoveryKey, mode: "recovery" });
  assert.equal(rd.data.items[0].title, "游戏账号 A");
  await assert.rejects(() => call("verify_backup", { file: summary.file, secret: "wrong-password-x", mode: "password" }), /备份密码不正确/);
  await assert.rejects(() => call("verify_backup", { file: summary.file, secret: "ZZZZ-ZZZZ-ZZZZ-ZZZZ", mode: "recovery" }), /恢复密钥/);

  // An old backup stays decryptable with the password valid at backup time,
  // even after the vault password changes.
  await call("change_password", { old: "master-pass-001", new: "brand-new-pass-002", regen: false });
  const rd2 = await call("read_backup", { file: summary.file, secret: "master-pass-001", mode: "password" });
  assert.equal(rd2.data.items[0].title, "游戏账号 A");

  // Tampered backup bytes must be rejected.
  const badFile = path.join(bkDir, "tampered.vaultbox");
  const bytes = fs.readFileSync(summary.file);
  bytes[bytes.length - 3] ^= 0x01;
  fs.writeFileSync(badFile, bytes);
  await assert.rejects(() => call("verify_backup", { file: badFile, secret: "master-pass-001", mode: "password" }), /解密失败|损坏|篡改/);
  await assert.rejects(() => call("verify_backup", { file: badFile, secret: "anything-at-all", mode: "password" }), /解密失败|损坏|篡改|密码不正确/);
  assert.equal((await call("list_backups", { target: bkDir })).length, 1, "invalid files are not listed");
  fs.rmSync(badFile);

  // Export an encrypted backup to an exact path.
  const exportPath = path.join(bkDir, "manual-export.vaultbox");
  const exp = await call("export_backup", { file: exportPath });
  assert.equal(exp.verified, true);
  assert.ok(fs.existsSync(exportPath));

  // Modify vault, then restore the first backup (overwrite).
  data.items[0].title = "被修改的标题";
  data.items.push({ ...data.items[0], id: "i2", title: "新增条目" });
  await call("save_vault", { data });
  const restored = await call("restore_backup", { file: summary.file, secret: "master-pass-001", mode: "password" });
  assert.equal(restored.data.items.length, 1);
  assert.equal(restored.data.items[0].title, "游戏账号 A");
  assert.ok(restored.safetyBackup && fs.existsSync(restored.safetyBackup));
  assert.ok(restored.safetyBackup.includes(`${path.sep}safety${path.sep}`));
  assert.equal(restored.via, "password");
  assert.equal((await call("session_status")).data.items.length, 1);

  // After restore the session is unlocked and usable (password at backup time works).
  await call("lock_vault");
  await call("unlock_vault", { secret: "master-pass-001", mode: "password" });
  // The pre-restore safety copy is a valid encrypted vault of its own.
  const safetyBytes = fs.readFileSync(restored.safetyBackup);
  assert.ok(safetyBytes.toString("utf8").includes('"format":"vaultbox-vault"'));
  assert.ok(!safetyBytes.toString("utf8").includes("被修改的标题"));

  // Restore using recovery key as well.
  await call("lock_vault");
  const restored2 = await call("restore_backup", { file: summary.file, secret: created.recoveryKey, mode: "recovery" });
  assert.equal(restored2.via, "recovery");

  // Retention keeps the newest N backups (the freshly written one is never deleted).
  const bk2 = tmpDir("bk-rotate");
  const files = [];
  for (let i = 0; i < 3; i++) {
    const s = await call("run_backup", { target: bk2, retention: 2 });
    files.push(path.basename(s.file));
    await new Promise((r) => setTimeout(r, 1100)); // distinct mtimes for deterministic rotation
  }
  const left = (await call("list_backups", { target: bk2 })).map((b) => b.name);
  assert.equal(left.length, 2);
  assert.ok(left.includes(files[2]), "newest backup is kept");
  assert.ok(!left.includes(files[0]), "oldest backup was rotated out");

  backend.dispose();
  for (const d of [dir, bkDir, bk2]) fs.rmSync(d, { recursive: true, force: true });
});

test("clipboard auto-clear only clears when content is unchanged", async () => {
  const dir = tmpDir("clip");
  const clip = fakeClipboard();
  const backend = createBackend({ dataDir: dir, clipboard: clip, dialogs: noDialogs });
  await backend.invoke("copy_secret", { text: "secret-A", seconds: 1 });
  assert.equal(clip.state.value, "secret-A");
  await new Promise((r) => setTimeout(r, 1400));
  assert.equal(clip.state.value, null, "unchanged clipboard is cleared");
  assert.equal(clip.state.clears, 1);

  await backend.invoke("copy_secret", { text: "secret-B", seconds: 1 });
  clip.state.value = "user copied something else";
  await new Promise((r) => setTimeout(r, 1400));
  assert.equal(clip.state.value, "user copied something else", "user's own clipboard content is left alone");
  assert.equal(clip.state.clears, 1);

  await backend.invoke("copy_secret", { text: "secret-C", seconds: 0 });
  assert.equal(clip.state.value, "secret-C");
  backend.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("text file helpers: UTF-8 BOM stripped, invalid UTF-8 rejected", async () => {
  const dir = tmpDir("txt");
  const backend = createBackend({ dataDir: dir, clipboard: fakeClipboard(), dialogs: noDialogs });
  const file = path.join(dir, "out", "a.csv");
  await backend.invoke("write_text_file", { file, content: "标题,用户名\r\n测试,张三\r\n" });
  assert.equal(await backend.invoke("read_text_file", { file }), "标题,用户名\r\n测试,张三\r\n");

  const bom = path.join(dir, "bom.csv");
  fs.writeFileSync(bom, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("标题\n", "utf8")]));
  assert.equal(await backend.invoke("read_text_file", { file: bom }), "标题\n");

  const bad = path.join(dir, "bad.csv");
  fs.writeFileSync(bad, Buffer.from([0xff, 0xfe, 0x00, 0x41]));
  await assert.rejects(() => backend.invoke("read_text_file", { file: bad }), /UTF-8/);
  await assert.rejects(() => backend.invoke("read_text_file", { file: path.join(dir, "missing.csv") }), /读取文件失败/);
  backend.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// HTTP transport (token enforcement, command execution)
// ---------------------------------------------------------------------------

test("http server: token-gated API, static index.html, ping", async () => {
  const dir = tmpDir("http");
  const port = 17950 + Math.floor(Math.random() * 200);
  const child = spawn(
    process.execPath,
    [path.join(__dirname, "index.mjs"), "--no-open", `--port=${port}`, `--data-dir=${dir}`],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  child.stdout.on("data", (d) => (output += d.toString()));
  child.stderr.on("data", (d) => (output += d.toString()));
  const base = `http://127.0.0.1:${port}`;

  try {
    // wait for listen
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      try {
        const r = await fetch(`${base}/api/ping`);
        up = r.ok;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    assert.ok(up, `server did not start: ${output}`);
    const ping = await (await fetch(`${base}/api/ping`)).json();
    assert.equal(ping.app, "vaultbox");

    // Without a token the command endpoint refuses the request.
    const noToken = await fetch(`${base}/api/cmd`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cmd: "vault_status", args: {} }),
    });
    assert.equal(noToken.status, 403);

    // A remote Origin cannot obtain the token.
    const evil = await fetch(`${base}/api/token`, { headers: { Origin: "https://evil.example" } });
    assert.equal(evil.status, 403);

    // Same-origin (loopback) gets the token and can invoke commands.
    const tok = await (await fetch(`${base}/api/token`)).json();
    assert.ok(tok.token && tok.token.length > 20);
    const call = async (cmd, args = {}) => {
      const r = await fetch(`${base}/api/cmd`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-vaultbox-token": tok.token },
        body: JSON.stringify({ cmd, args }),
      });
      return r.json();
    };
    const st = await call("vault_status");
    assert.equal(st.ok, true);
    assert.equal(st.result.exists, false);
    assert.equal(st.result.dataDir, path.resolve(dir));

    const bad = await call("no_such_command");
    assert.equal(bad.ok, false);

    // Static root serves the built app when dist/ exists (HTTP 404 with a hint otherwise).
    const root = await fetch(`${base}/`);
    if (fs.existsSync(path.join(__dirname, "..", "dist", "index.html"))) {
      assert.equal(root.status, 200);
      assert.match(root.headers.get("content-type") || "", /text\/html/);
      assert.ok((root.headers.get("content-security-policy") || "").includes("default-src 'self'"));
    } else {
      assert.equal(root.status, 404);
    }

    // The live token works for creating a vault over HTTP.
    const created = await call("create_vault", { name: "HTTP", password: "http-password-01" });
    assert.equal(created.ok, true);
    assert.ok(created.result.recoveryKey);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// LAN sync (desktop side protocol, simulated phone client)
// ---------------------------------------------------------------------------

test("LAN sync: pairing code, encrypted exchange, two-way merge, rotation and lock stop", async () => {
  const dir = tmpDir("lansync");
  const backend = createBackend({ dataDir: dir, clipboard: fakeClipboard(), dialogs: noDialogs });
  try {
    await backend.invoke("create_vault", { name: "同步测试", password: "lan-sync-password-01" });
    const local = (await backend.invoke("session_status", {})).data;
    const mkItem = (id, title, updatedAt, tags = []) => ({
      id,
      title,
      username: "u",
      password: "p",
      url: "",
      notes: "",
      categoryId: local.categories[0].id,
      tags,
      favorite: false,
      fields: [],
      createdAt: "2026-01-01T00:00:00+08:00",
      updatedAt,
    });
    local.items.push(mkItem("local-1", "电脑条目", "2026-01-01T00:00:00+08:00", ["电脑"]));
    local.items.push(mkItem("shared-1", "旧标题", "2026-01-01T00:00:00+08:00"));
    await backend.invoke("save_vault", { data: local });

    const st0 = await backend.invoke("lan_sync_start", {});
    assert.equal(st0.active, true);
    assert.match(st0.code, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    assert.ok(st0.port >= 17895);
    const base = `http://127.0.0.1:${st0.port}`;

    const ping = await (await fetch(`${base}/vaultbox-sync/ping`)).json();
    assert.equal(ping.ok, true);
    assert.equal(ping.app, "vaultbox");

    const post = async (p, body) => {
      const r = await fetch(`${base}${p}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: r.status, json: await r.json() };
    };

    const noncePhone = Buffer.alloc(16, 7);
    const hello = await post("/vaultbox-sync/hello", {
      client: "TestPhone",
      nonce: noncePhone.toString("base64"),
    });
    assert.equal(hello.status, 200);
    assert.equal(hello.json.ok, true);
    assert.equal(hello.json.vaultName, "同步测试");
    const salt = Buffer.from(hello.json.salt, "base64");
    const noncePc = Buffer.from(hello.json.noncePC, "base64");
    assert.equal(salt.length, 16);
    assert.equal(noncePc.length, 16);

    const authKey = deriveAuthKey(st0.code, salt, hello.json.kdf);
    const sessionKey = deriveSessionKey(authKey, noncePhone, noncePc);
    const phoneData = JSON.parse(JSON.stringify(local));
    phoneData.vaultName = "手机上的名字";
    phoneData.items = phoneData.items.filter((i) => i.id !== "local-1");
    phoneData.items.push(mkItem("phone-1", "手机条目", "2026-01-03T00:00:00+08:00", ["手机", "新标签"]));
    const shared = phoneData.items.find((i) => i.id === "shared-1");
    shared.title = "手机更新的标题";
    shared.updatedAt = "2026-01-05T00:00:00+08:00";

    const sealedPhone = sealWithKey(
      sessionKey,
      Buffer.from(JSON.stringify({ data: phoneData }), "utf8"),
      SYNC_AAD,
    );
    const phoneProof = phoneProofFor(authKey, noncePhone.toString("base64"), noncePc.toString("base64"));

    // A wrong proof is rejected but does not consume the pending pairing.
    const bad = await post("/vaultbox-sync/exchange", { proof: "00".repeat(32), payload: sealedPhone });
    assert.equal(bad.status, 403);

    const ex = await post("/vaultbox-sync/exchange", { proof: phoneProof, payload: sealedPhone });
    assert.equal(ex.status, 200, JSON.stringify(ex.json));
    assert.equal(ex.json.ok, true);
    assert.equal(ex.json.proofPC, pcProofFor(authKey, noncePhone.toString("base64"), noncePc.toString("base64")));

    const mergedReply = JSON.parse(openWithKey(sessionKey, ex.json.payload, SYNC_AAD).toString("utf8")).data;
    assert.deepEqual(
      mergedReply.items.map((i) => i.id).sort(),
      ["local-1", "phone-1", "shared-1"],
    );
    assert.equal(mergedReply.items.find((i) => i.id === "shared-1").title, "手机更新的标题");
    assert.ok(mergedReply.tags.some((t) => t.name === "手机"));
    assert.ok(mergedReply.tags.some((t) => t.name === "新标签"));
    assert.equal(ex.json.stats.addedItems, 1);
    assert.equal(ex.json.stats.updatedItems, 1);

    // The desktop vault now holds the merged data; status exposes it once per revision.
    const st1 = await backend.invoke("lan_sync_status", { since: 0 });
    assert.equal(st1.revision, 1);
    assert.ok(st1.data && st1.data.items.some((i) => i.id === "phone-1"));
    assert.equal(st1.data.vaultName, "同步测试");
    assert.notEqual(st1.code, st0.code);
    const st1b = await backend.invoke("lan_sync_status", { since: 1 });
    assert.equal(st1b.data, null);
    const session = await backend.invoke("session_status", {});
    assert.ok(session.data.items.some((i) => i.id === "phone-1"));
    assert.ok(session.data.items.some((i) => i.id === "local-1"));

    // Pairing is one-time: the same pending handshake cannot be replayed.
    const replay = await post("/vaultbox-sync/exchange", { proof: phoneProof, payload: sealedPhone });
    assert.equal(replay.status, 409);

    // Locking stops the LAN server and refuses to restart until unlocked.
    await backend.invoke("lock_vault", {});
    const st2 = await backend.invoke("lan_sync_status", { since: 0 });
    assert.equal(st2.active, false);
    await assert.rejects(() => fetch(`${base}/vaultbox-sync/ping`));
    await assert.rejects(() => backend.invoke("lan_sync_start", {}));
  } finally {
    backend.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
