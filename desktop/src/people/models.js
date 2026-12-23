/**
 * The four files that find and compare people, and how to know they are the real
 * ones. They are not in git (too large): `npm run models` fetches them.
 * All from OpenCV's own collection, free for any use (MIT and Apache 2.0).
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const FOLDER = path.join(__dirname, "..", "..", "models");

const MODELS = {
  // finds faces, with eyes, nose and mouth
  face: { folder: "face_detection_yunet", file: "face_detection_yunet_2026may.onnx", sha256: "ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0" },
  // a face as 128 numbers
  faceNumbers: { folder: "face_recognition_sface", file: "face_recognition_sface_2021dec.onnx", sha256: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79" },
  // finds whole people
  person: { folder: "object_detection_nanodet", file: "object_detection_nanodet_2022nov.onnx", sha256: "4b82da9944b88577175ee23a459dce2e26e6e4be573def65b1055dc2d9720186" },
  // clothes and build as 768 numbers
  bodyNumbers: { folder: "person_reid_youtureid", file: "person_reid_youtu_2021nov.onnx", sha256: "0579683334d4b9440221606dcb461656dd0dc64143b18f48faedaced9b4f580d" },
};

const isReal = (data, { sha256 }) => crypto.createHash("sha256").update(data).digest("hex") === sha256;

/** The file's content. Throws when it is missing or is not the file we chose. */
async function readModel(name) {
  const data = await fs.promises.readFile(path.join(FOLDER, MODELS[name].file));
  if (!isReal(data, MODELS[name])) throw new Error(`${MODELS[name].file} is not the original file`);
  return data;
}

module.exports = { FOLDER, MODELS, isReal, readModel };
