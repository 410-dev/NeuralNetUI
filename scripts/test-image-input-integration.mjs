// A picture on its way to the model: kept as it was uploaded, sent in the size the model's settings ask for.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { changeModel, connection, done, model, modelServer, startApp } from "./lib/app.mjs";

const server = await modelServer({ models: ["vision"] }), app = await startApp();
await app.connect([connection("images", server.url, [model("vision", "images", { imageInput: true })])]);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
// Noise, so that a wrong picture or a scaled original cannot look right.
const picture = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: "#2c5e84", noise: { type: "gaussian", mean: 128, sigma: 30 } } }).png().toBuffer();

const form = new FormData();
form.append("files", new File([picture], "noise.png", { type: "image/png" }));
form.append("thumbnail-0", new File([await sharp(picture).resize(512).jpeg().toBuffer()], "noise.jpg", { type: "image/jpeg" }));
form.append("dimensions-0", JSON.stringify({ width: 2400, height: 1200 })); form.append("retained", "true");
const { attachments: [attachment] } = await app.json("/api/uploads", "POST", form);
const bytes = async query => Buffer.from(await (await app.request(`/api/uploads/${attachment.id}?${query}`)).arrayBuffer());
assert.equal(hash(await bytes("download=1")), hash(picture), "the original keeps every byte");
const preview = await sharp(await bytes("variant=thumbnail")).metadata();
assert.ok(preview.width < 2400 && preview.height < 1200, "the preview is a small one");

let asked = 0;
async function sentPicture(settings) {
  await app.config(value => changeModel(value, "vision", settings));
  await app.ask(`image-${++asked}`, "vision", [{ role: "user", content: "Describe this image.", attachments: [attachment] }]);
  const content = server.calls.at(-1).messages.findLast(message => message.role === "user").content;
  const pictures = content.filter(part => part.type === "image_url");
  assert.equal(pictures.length, 1); assert.ok(content.some(part => part.type === "text" && part.text.includes("Describe this image.")));
  const { width, height } = await sharp(Buffer.from(pictures[0].image_url.url.split(",")[1], "base64")).metadata();
  return [width, height];
}
assert.deepEqual(await sentPicture({ visionImageMode: "max-resolution", visionMaxEdgePixels: 1024 }), [1024, 512]);
assert.deepEqual(await sentPicture({ visionImageMode: "max-resolution", visionMaxEdgePixels: 512 }), [512, 256], "a new limit does not use the old copy");
assert.deepEqual(await sentPicture({ visionImageMode: "original" }), [2400, 1200]);
assert.equal(hash(await bytes("download=1")), hash(picture));

// ---- a model that reads no pictures says so instead of ignoring one
await app.config(value => changeModel(value, "vision", { imageInput: false }));
await app.ask("blind", "vision", [{ role: "user", content: "And now?", attachments: [attachment] }], { expected: "error" });
done("original kept, preview, both size settings, and a refusal by a model without image input");
