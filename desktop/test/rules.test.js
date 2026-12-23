const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { SITE, siteFrom, mayNavigate, popupAction, mayUse } = require("../src/rules");
const { saveCopy, readCopy } = require("../src/unsentCopy");

test("another site can never be opened as the app", () => {
  assert.equal(siteFrom(["app.exe"]), SITE);
  assert.equal(siteFrom(["--site=https://evil.example"]), SITE);
  assert.equal(siteFrom(["--site=http://localhost.evil.example"]), SITE);
  assert.equal(siteFrom(["--site=http://localhost:4555/x"]), "http://localhost:4555");
});

test("the window stays on the site and payment pages", () => {
  assert.equal(mayNavigate(SITE + "/students", SITE), true);
  assert.equal(mayNavigate("https://payment.bkash.com/x", SITE), true);
  assert.equal(mayNavigate("https://bkash.com.evil.example/", SITE), false);
  assert.equal(mayNavigate("https://notbkash.com/", SITE), false);
  assert.equal(mayNavigate("http://payment.bkash.com/x", SITE), false);
  assert.equal(mayNavigate(SITE + ".evil.example/", SITE), false);
  assert.equal(mayNavigate("file:///C:/Windows", SITE), false);
});

test("print windows open, links go to the browser, programs are refused", () => {
  assert.equal(popupAction("about:blank", SITE), "allow");
  assert.equal(popupAction("", SITE), "allow");
  assert.equal(popupAction("https://drive.google.com/x", SITE), "browser");
  assert.equal(popupAction("file:///C:/Windows/System32/calc.exe", SITE), "deny");
  assert.equal(popupAction("ms-settings:", SITE), "deny");
});

test("permissions are for the site only", () => {
  assert.equal(mayUse("geolocation", SITE + "/settings", SITE), true);
  assert.equal(mayUse("geolocation", "https://payment.bkash.com/", SITE), false);
  assert.equal(mayUse("media", SITE, SITE), false);
});

test("the unsent copy is encrypted, survives a bad file, and is never written readable", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unsent-"));
  const file = path.join(dir, "copy.bin");
  const flip = (b) => Buffer.from(b.map((x) => x ^ 0x5a));
  const lock = { isEncryptionAvailable: () => true, encryptString: (s) => flip(Buffer.from(s)), decryptString: (b) => flip(b).toString() };
  try {
    assert.equal(readCopy(file, lock), null);
    assert.equal(saveCopy(file, '[{"amount":500}]', lock), true);
    assert.equal(fs.readFileSync(file).includes("amount"), false);
    assert.equal(readCopy(file, lock), '[{"amount":500}]');
    assert.equal(saveCopy(file, '{"not":"a list"}', lock), false);
    assert.equal(saveCopy(file, "[]", { ...lock, isEncryptionAvailable: () => false }), false);
    assert.equal(readCopy(file, lock), '[{"amount":500}]');
    fs.writeFileSync(file, "broken");
    assert.equal(readCopy(file, lock), null);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
