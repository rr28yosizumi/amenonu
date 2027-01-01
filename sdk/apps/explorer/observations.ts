// Build the stress fixture off the UI thread. Only a Blob crosses to the host.
self.onmessage = ({ data: [lon, lat] }: MessageEvent<[number, number]>) => {
  const parts: string[] = ['{"type":"FeatureCollection","features":['];
  for (let i = 0; i < 100000; i++) {
    const x = i ? 129 + ((i * 149) % 100000) / 6000 : lon;
    const y = i ? 30 + ((i * 6971) % 100000) / 6500 : lat;
    parts.push(
      (i ? "," : "") +
        JSON.stringify({
          type: "Feature",
          id: i,
          properties: { name: "観測点 " + i },
          geometry: { type: "Point", coordinates: [x, y] },
        }),
    );
  }
  parts.push("]}");
  self.postMessage(new Blob([parts.join("")]));
};
export {};
