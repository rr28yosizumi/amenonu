import type * as T from "three";
export function shown(node: T.Object3D) {
  for (let n: T.Object3D | null = node; n; n = n.parent)
    if (!n.visible) return false;
  return true;
}

export function mapVisible(node: T.Object3D, opacity: number) {
  return opacity > 0 && shown(node);
}
