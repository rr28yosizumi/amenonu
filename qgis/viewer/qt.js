// The embedded and standalone modes share one set of viewer event handlers.
// The Qt host exchanges only control state, with a numeric CSV returned only on explicit export.
const el = (id) => document.getElementById(id);
const checks = ["follow", "stream", "link", "followTime", "cutaway", "measure"];
const inputs = ["frame", "slice", "opacity", "baseAlpha", "gap"];
const changes = ["speed", "palette", "meters", "relief"];
const buttons = [
  "profileUndo",
  "profileClear",
  "play",
  "reset",
  "clearSelection",
  "overlay",
  "split",
];
const text = [
  "liveMsg",
  "streamStatus",
  "interval",
  "selection",
  "date",
  "band",
  "baseNames",
  "altitude",
  "metric",
  "grid",
  "summary",
  "height",
  "credits",
  "pick",
  "performance",
  "coords",
  "play",
];
const sections = [
  "live",
  "streamControl",
  "clock",
  "vertical",
  "ground",
  "baseControl",
  "reliefControl",
  "measureControl",
  "analysis",
  "layout",
];
function apply([id, value, target]) {
  const rows = Array.from(el("layers").children);
  const row = rows.find((r) => r.dataset.layer === target);
  if (target && !row) return;
  if (id === "active") {
    row?.querySelector("button").click();
    return;
  }
  if (id === "visible") {
    const item = row?.querySelector("input");
    if (item && item.checked !== value) item.click();
    return;
  }
  if (
    target &&
    row.querySelector("button").getAttribute("aria-pressed") !== "true"
  )
    return;
  const control = el(id);
  if (!control || control.disabled || control.closest("[hidden]")) return;
  if (buttons.includes(id)) control.click();
  if (checks.includes(id) && control.checked !== value) control.click();
  if (inputs.includes(id) || changes.includes(id)) {
    control.value = value;
    control.dispatchEvent(new Event(inputs.includes(id) ? "input" : "change"));
  }
}
const fields = (ids, read) =>
  Object.fromEntries(ids.map((id) => [id, read(el(id))]));
function snapshot() {
  const rows = Array.from(el("layers").children);
  const layers = rows.map((r) => ({
    id: r.dataset.layer,
    name: r.querySelector("button").textContent,
    active: r.querySelector("button").getAttribute("aria-pressed") === "true",
    visible: r.querySelector("input").checked,
  }));
  const legend = Array.from(el("legend").childNodes, (n) => [
    n.querySelector?.("i")?.style.backgroundColor || "",
    n.textContent,
  ]);
  const view = el("view");
  return {
    ...fields(text, (e) => e.textContent),
    ...fields(checks, (e) => e.checked),
    ...fields([...inputs, ...changes], (e) => e.value),
    ...fields(sections, (e) => !e.hidden),
    layers,
    legend,
    style: !el("palette").parentElement.hidden,
    colors:
      el("legend")
        .querySelector("div")
        ?.style.backgroundImage.match(/rgb\([^)]+\)/g) ?? [],
    split: el("split").getAttribute("aria-pressed") === "true",
    clear: !el("clearSelection").disabled,
    measured: !el("profileCSV").disabled,
    frames: +el("frame").max,
    levels: +el("slice").max,
    full:
      view.clientWidth === innerWidth &&
      view.clientHeight === innerHeight &&
      !document.querySelector("aside").offsetWidth &&
      !document.querySelector("footer").offsetWidth,
  };
}
export function bindQt(token, port, csv) {
  const socket = new WebSocket("ws://127.0.0.1:" + port);
  let last = "",
    sequence = 0,
    timer;
  function update() {
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 65536)
      return;
    const data = JSON.stringify([sequence, snapshot()]);
    if (data !== last) socket.send(data);
    last = data;
  }
  socket.onopen = () => {
    socket.send(token);
    update();
    timer = setInterval(update, 140);
  };
  socket.onmessage = (event) => {
    const [id, command] = JSON.parse(event.data);
    sequence = id;
    if (command[0] === "profileCSV")
      socket.send(JSON.stringify([sequence, { csv: csv() }]));
    else apply(command);
    update();
  };
  socket.onclose = () => clearInterval(timer);
  window.addEventListener("pagehide", () => socket.close(), { once: true });
}
