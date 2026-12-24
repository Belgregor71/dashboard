import express from "express";
import { readFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

import { loopbackOnly } from "../middleware/security.js";

/* The family's own videos of the dogs they have lost
   (src/v3/subjects/dog-video.js, features.v3DogVideos). Private: the clips live only in
   the gitignored data/dog-videos/ and only the kiosk may read them. No files on a box:
   both routes 404 and the wall says it cannot find one. */
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "dog-videos");
const kioskOnly = loopbackOnly("The dogs' videos");
const none = (res) => res.status(404).json({ error: "No such video on this box" });

const router = express.Router();

router.get("/api/dog-videos", kioskOnly, async (_req, res) => {
  try {
    res.json(JSON.parse(await readFile(path.join(DIR, "index.json"), "utf8")));
  } catch {
    none(res);
  }
});

// An id is hex and dashes only, so it can never name anything outside the folder.
router.get("/api/dog-videos/:id", kioskOnly, (req, res) => {
  if (!/^[0-9a-f-]{1,40}$/.test(req.params.id)) return none(res);
  res.sendFile(path.join(DIR, `${req.params.id}.mp4`), (err) => {
    if (err && !res.headersSent) none(res);
  });
});

export default router;
