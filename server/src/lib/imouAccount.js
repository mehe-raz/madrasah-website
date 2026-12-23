// The institution's one Imou developer account (table imou_account). The App
// Secret is stored encrypted and never leaves this server.
const db = require("../db");
const { seal, open } = require("./secretBox");
const { ImouError } = require("./imouCloud");

const PURPOSE = "imou-app-secret";
const sealSecret = (appSecret) => seal(appSecret, PURPOSE);
const openSecret = (row) => row && open(row.secretEnc, PURPOSE);

async function imouAccount() {
  const row = await db.get('SELECT "appId", "secretEnc", region FROM imou_account WHERE id = 1');
  const appSecret = openSecret(row);
  if (!appSecret) throw new ImouError("NO_ACCOUNT", "আগে Imou অ্যাকাউন্ট যুক্ত করুন");
  return { appId: row.appId, appSecret, region: row.region };
}

module.exports = { imouAccount, sealSecret, openSecret };
