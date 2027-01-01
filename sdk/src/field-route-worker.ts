import { walkingRoute, type NetworkRequest } from "./field-network.js";
self.onmessage = ({ data: d }: MessageEvent<NetworkRequest>) => {
  try {
    self.postMessage({
      result: walkingRoute(d.links, d.from, d.to, d.options),
    });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
