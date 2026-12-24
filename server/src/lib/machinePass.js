// Lets the Android app's machine screen (it can open a door) be used only when it
// was opened from the devices page by an Admin: any page can open the app's links.
const jwt = require("jsonwebtoken");
const { JWT_SECRET } = require("../middleware/auth");
const tenantContext = require("../tenantContext");

const PURPOSE = "machine-screen";
const institution = () => tenantContext.get()?.institution?.code || "";

const signMachinePass = () => jwt.sign({ purpose: PURPOSE, institution: institution() }, JWT_SECRET, { expiresIn: 5 * 60 * 60 }) // several machines, ten minutes each;

function isMachinePass(token) {
  try {
    const pass = jwt.verify(token, JWT_SECRET);
    return pass.purpose === PURPOSE && pass.institution === institution();
  } catch {
    return false;
  }
}

module.exports = { signMachinePass, isMachinePass };
