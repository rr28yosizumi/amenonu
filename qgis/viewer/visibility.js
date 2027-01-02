import { deckLevel } from "./ribbon.js";
import { Box3, Frustum, Matrix4, Vector3 } from "@three";
import { pointsOf, projector } from "./original.js";

export function cameraState(camera, target) {
  camera.updateMatrixWorld();
  const distance = camera.position.distanceTo(target);
  const frustum = new Frustum().setFromProjectionMatrix(
    new Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    ),
  );
  return { lod: distance > 3 ? "far" : distance > 2 ? "mid" : "near", frustum };
}

// Build once per dataset and projection. Parent bounds include crossing lines,
// overhanging markers and extrusions. Keep input order for alpha blending.
export function spatialIndex(records, view) {
  const project = projector(view);
  const rows = records.map((item, order) => {
    const box = new Box3();
    for (const pair of item.kind ? pointsOf(item) : item.feature.rings[0]) {
      const p = project(pair);
      box.expandByPoint(new Vector3(p.x, 0, p.y));
    }
    if (item.ribbon) {
      const deck = item.ribbon;
      box.expandByScalar(deck.width / view.span);
      if (deck.mode === "relative") {
        box.min.y = (deck.low - deck.thickness) / view.span;
        box.max.y = deck.high / view.span;
        return { box, item, order };
      }
      // Store absolute elevations in metres. Transform them in the query,
      // so a DEM or relief change does not require rebuilding the tree.
      // The box's y interval contains only terrain-relative items.
      box.min.y = Infinity;
      box.max.y = -Infinity;
      return {
        box,
        item,
        order,
        absolute: { low: deck.low, high: deck.high, depth: deck.thickness },
      };
    }
    const pad = item.kind
      ? (Math.max(4, item.style.width || 0) + (item.style.stroke?.[1] || 0)) /
        768
      : 0;
    box.expandByScalar(pad);
    if (item.base !== undefined)
      box.min.y += Math.min(0, item.base / view.span);
    box.max.y +=
      (item.kind
        ? Math.max(0, item.height)
        : (item.feature.statistic?.extrusionM ?? 0)) /
        view.span +
      0.005;
    return { box, item, order };
  });
  function build(list) {
    const box = new Box3();
    let absolute;
    for (const row of list) {
      box.union(row.box);
      if (row.absolute) {
        const a = row.absolute;
        absolute = absolute
          ? {
              low: Math.min(absolute.low, a.low),
              high: Math.max(absolute.high, a.high),
              depth: Math.max(absolute.depth, a.depth),
            }
          : a;
      }
    }
    if (list.length <= 32) return { box, absolute, list };
    const axis = box.max.x - box.min.x > box.max.z - box.min.z ? "x" : "z";
    list.sort((a, b) => a.box.min[axis] - b.box.min[axis]);
    const mid = list.length >> 1;
    return {
      box,
      absolute,
      left: build(list.slice(0, mid)),
      right: build(list.slice(mid)),
    };
  }
  const root = build(rows);
  return (frustum, offset) => {
    const found = [],
      test = new Box3();
    function visible({ box, absolute }) {
      if (
        box.min.x > 0.5 ||
        box.max.x < -0.5 ||
        box.min.z > 0.5 ||
        box.max.z < -0.5
      )
        return false;
      test.copy(box);
      test.min.y += offset + (view.ground?.low ?? 0);
      test.max.y += offset + (view.ground?.high ?? 0);
      if (absolute) {
        test.min.y = Math.min(
          test.min.y,
          deckLevel(view, absolute.low) - absolute.depth / view.span + offset,
        );
        test.max.y = Math.max(
          test.max.y,
          deckLevel(view, absolute.high) + offset,
        );
      }
      // Round-off at a deck boundary must not cull a touching surface.
      test.min.y -= 1e-9;
      test.max.y += 1e-9;
      return frustum.intersectsBox(test);
    }
    function visit(node) {
      if (!visible(node)) return;
      if (node.list) {
        for (const row of node.list) if (visible(row)) found.push(row);
      } else {
        visit(node.left);
        visit(node.right);
      }
    }
    visit(root);
    return found.sort((a, b) => a.order - b.order).map((r) => r.item);
  };
}
