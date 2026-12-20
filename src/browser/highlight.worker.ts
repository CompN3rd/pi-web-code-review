import { highlightSnapshot } from "./highlight.js";
import type { Snapshot } from "./model.js";

self.onmessage = ({ data }: MessageEvent<Snapshot>) => {
  self.postMessage(highlightSnapshot(data));
};
