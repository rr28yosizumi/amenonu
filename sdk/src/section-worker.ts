import { analyze } from "./section-data.js";
self.onmessage = ({ data }) => {
  try {
    self.postMessage({ stats: analyze(data.buf, data.eye, data.target) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
