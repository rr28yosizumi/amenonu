export type Attribution = {
  kind: "basemap" | "terrain" | "buildings";
  text: string;
  url?: string;
};
export function attribution(
  kind: Attribution["kind"],
  html: string,
): Attribution {
  if (!html.includes("<")) return { kind, text: html.trim() };
  if (typeof DOMParser === "undefined")
    return { kind, text: html.replace(/<[^>]*>/g, "").trim() };
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script,style").forEach((n) => n.remove());
  const item: Attribution = { kind, text: doc.body.textContent?.trim() ?? "" };
  for (const a of doc.querySelectorAll<HTMLAnchorElement>("a[href]"))
    if (a.protocol === "https:") {
      item.url = a.href;
      break;
    }
  return item;
}
