import { city } from "../hello/city";
import { startField } from "../field/main";
const { source, blocks } = city();
startField(source.style, "", blocks).catch((e) => {
  const message = document.createElement("p");
  message.style.cssText =
    "position:fixed;inset:10%;background:white;color:#163340;padding:20px";
  message.textContent = "地図を開始できません。" + String(e);
  document.body.append(message);
});
