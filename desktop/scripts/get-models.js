// npm run models: fetches the files of src/people/models.js into desktop/models/ (150 MB).
const fs = require("fs");
const path = require("path");
const { FOLDER, MODELS, isReal } = require("../src/people/models");

const FROM = "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models";

(async () => {
  fs.mkdirSync(FOLDER, { recursive: true });
  for (const model of Object.values(MODELS)) {
    const file = path.join(FOLDER, model.file);
    if (fs.existsSync(file) && isReal(fs.readFileSync(file), model)) {
      console.log("ok     ", model.file);
      continue;
    }
    const answer = await fetch(`${FROM}/${model.folder}/${model.file}`);
    const data = Buffer.from(await answer.arrayBuffer());
    if (!answer.ok || !isReal(data, model)) throw new Error(`${model.file}: not the expected file (${answer.status})`);
    fs.writeFileSync(file, data);
    console.log("fetched", model.file);
  }
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
