//! Bounded, reusable workspace per WebAssembly instance. Coordinates in cells.
use std::{cell::RefCell, cmp::Reverse, collections::BinaryHeap};
#[derive(Default)]
struct Grid {
    n: usize,
    mask: Vec<u8>,
    height: Vec<f32>,
    tri: Vec<f32>,
    dirty: Vec<usize>,
    dist: Vec<u32>,
    prev: Vec<u8>,
    path: Vec<u32>,
    queue: BinaryHeap<Reverse<(u32, u32, usize)>>,
}
thread_local! {static G:RefCell<Grid>=RefCell::default();}
impl Grid {
    fn new(n: usize) -> Self {
        Self {
            n,
            mask: vec![0; n * n],
            height: vec![0.; n * n],
            tri: vec![0.; 6 * 4096],
            ..Default::default()
        }
    }
    fn terrain(&mut self) {
        // The 65x65 DEM lattice fits in the otherwise idle triangle staging buffer.
        let n = self.n;
        for (k, h) in self.height.iter_mut().enumerate() {
            let u = ((k % n) as f64 + 0.5) * 64.0 / n as f64;
            let v = ((k / n) as f64 + 0.5) * 64.0 / n as f64;
            let i = u as usize + 65 * (v as usize);
            let a = u.fract();
            let b = v.fract();
            let row = |j: usize| self.tri[j] as f64 * (1.0 - a) + self.tri[j + 1] as f64 * a;
            *h = (row(i) * (1.0 - b) + row(i + 65) * b) as f32;
        }
    }
    // Project roofs and walls. Conservative triangle/box SAT includes thin edges.
    fn raster(&mut self, len: usize) {
        let n = self.n;
        for &[a, b, c, d, e, f] in self.tri.as_chunks::<6>().0.iter().take(len) {
            let x0 = a.min(c).min(e).floor().max(0.) as usize;
            let y0 = b.min(d).min(f).floor().max(0.) as usize;
            let x1 = (a.max(c).max(e).floor() + 1.).clamp(0., n as f32) as usize;
            let y1 = (b.max(d).max(f).floor() + 1.).clamp(0., n as f32) as usize;
            if x0 >= x1 || y0 >= y1 {
                continue;
            }
            let axes = [(b - d, c - a), (d - f, e - c), (f - b, a - e)].map(|(u, v)| {
                let l = u * a + v * b;
                let m = u * c + v * d;
                let h = u * e + v * f;
                let r = (u.abs() + v.abs()) * 0.5;
                (u, v, l.min(m).min(h) - r, l.max(m).max(h) + r)
            });
            for y in y0..y1 {
                for x in x0..x1 {
                    let i = y * n + x;
                    if self.mask[i] == 0
                        && axes.iter().all(|&(u, v, l, h)| {
                            let q = u * (x as f32 + 0.5) + v * (y as f32 + 0.5);
                            q >= l && q <= h
                        })
                    {
                        self.mask[i] = 1;
                    }
                }
            }
        }
    }
    fn free(&self, i: usize, r: f32) -> bool {
        let n = self.n;
        if i >= self.mask.len() || self.mask[i] != 0 {
            return false;
        }
        let x = i % n;
        let y = i / n;
        let k = (r + 0.5).floor() as usize;
        if x < k || y < k || x + k >= n || y + k >= n {
            return false;
        }
        for j in y - k..=y + k {
            for t in x - k..=x + k {
                if self.mask[j * n + t] != 0 {
                    let dx = (t.abs_diff(x) as f32 - 0.5).max(0.);
                    let dy = (j.abs_diff(y) as f32 - 0.5).max(0.);
                    if dx * dx + dy * dy <= r * r {
                        return false;
                    }
                }
            }
        }
        true
    }
    fn route(&mut self, a: usize, b: usize, r: f32, rise: f32, step: f32) -> usize {
        self.path.clear();
        if !(0.0..=32.0).contains(&r) || !self.free(a, r) || !self.free(b, r) {
            return 0;
        }
        let n = self.n;
        self.dist.resize(n * n, u32::MAX);
        for i in self.dirty.drain(..) {
            self.dist[i] = u32::MAX;
        }
        self.dirty.push(a);
        self.prev.resize(n * n, 0);
        self.queue.clear();
        self.queue.push(Reverse((0, 0, a)));
        self.dist[a] = 0;
        while let Some(Reverse((_, cost, i))) = self.queue.pop() {
            if self.dist[i] != cost {
                continue;
            }
            if i == b {
                let mut j = i;
                self.path.push(j as u32);
                while j != a {
                    // A predecessor is one of eight neighbours, encoded in a 3x3 grid.
                    let code = self.prev[j] as usize;
                    j = j + code % 3 + n * (code / 3) - n - 1;
                    self.path.push(j as u32);
                }
                self.path.reverse();
                return self.path.len();
            }
            let x = i % n;
            let y = i / n;
            for v in y.saturating_sub(1)..=(y + 1).min(n - 1) {
                for u in x.saturating_sub(1)..=(x + 1).min(n - 1) {
                    let j = v * n + u;
                    let diagonal = x != u && y != v;
                    let g = cost + if diagonal { 14 } else { 10 };
                    if g >= self.dist[j] || !self.free(j, r) {
                        continue;
                    }
                    if diagonal && (!self.free(y * n + u, r) || !self.free(v * n + x, r)) {
                        continue;
                    }
                    if (self.height[i] - self.height[j]).abs()
                        > step.max(if diagonal {
                            rise * std::f32::consts::SQRT_2
                        } else {
                            rise
                        })
                    {
                        continue;
                    }
                    let dx = u.abs_diff(b % n);
                    let dy = v.abs_diff(b / n);
                    let h = 10 * dx.max(dy) + 4 * dx.min(dy);
                    if self.dist[j] == u32::MAX {
                        self.dirty.push(j);
                    }
                    self.prev[j] = ((x + 1 - u) + 3 * (y + 1 - v)) as u8;
                    self.dist[j] = g;
                    self.queue.push(Reverse((g + h as u32, g, j)));
                }
            }
        }
        0
    }
}
#[no_mangle]
pub extern "C" fn init(n: usize) {
    assert!((2..=1024).contains(&n));
    G.with_borrow_mut(|g| *g = Grid::new(n));
}
#[no_mangle]
pub extern "C" fn ptr(which: u32) -> usize {
    G.with_borrow(|g| match which {
        0 => g.mask.as_ptr() as usize,
        1 => g.height.as_ptr() as usize,
        2 => g.tri.as_ptr() as usize,
        _ => g.path.as_ptr() as usize,
    })
}
#[no_mangle]
pub extern "C" fn terrain() {
    G.with_borrow_mut(Grid::terrain)
}
#[no_mangle]
pub extern "C" fn raster(len: usize) {
    G.with_borrow_mut(|g| g.raster(len))
}
#[no_mangle]
pub extern "C" fn route(a: usize, b: usize, r: f32, rise: f32, step: f32) -> usize {
    G.with_borrow_mut(|g| g.route(a, b, r, rise, step))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lattice_and_predecessors() {
        let mut g = Grid::new(8);
        for (i, value) in g.tri.iter_mut().enumerate().take(65 * 65) {
            *value = (i % 65 + i / 65) as f32;
        }
        g.terrain();
        assert_eq!((g.height[0], g.height[63]), (8., 120.));
        for i in [0, 1, 2, 8, 10, 16, 17, 18] {
            assert_eq!(g.route(9, i, 0., 20., 0.), 2);
            assert_eq!(g.path, [9, i as u32]);
        }
    }
    #[test]
    fn barrier() {
        let mut g = Grid::new(8);
        g.tri[..6].copy_from_slice(&[3.1, -1., 3.1, 10., 3.2, 5.]);
        g.raster(1);
        assert_eq!(g.route(9, 14, 0.3, 1., 0.), 0);
        g.mask[35] = 0;
        assert!(g.route(9, 14, 0.3, 1., 0.) > 0);
        assert_eq!(g.route(9, 14, 0.7, 1., 0.), 0);
    }
    #[test]
    fn corner_and_slope() {
        let mut g = Grid::new(4);
        g.mask[1] = 1;
        g.mask[4] = 1;
        assert_eq!(g.route(0, 5, 0., 1., 0.), 0);
        g.mask.fill(0);
        g.height[5] = 2.;
        assert_eq!(g.route(0, 5, 0., 1., 0.), 0);
        assert_eq!(g.route(0, 5, 0., 1., 2.), 2);
        assert_eq!(g.route(0, 16, 0., 1., 0.), 0);
    }
}

// Each directed edge is (source, destination, positive cost in centimetres).
// The dedicated routing instance reuses its input allocation for the result.
thread_local! {static EDGES:RefCell<Vec<u32>>=const {RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn road_buffer(count: usize) -> usize {
    EDGES.with_borrow_mut(|e| {
        assert!(count <= 2_000_000);
        e.resize(count * 3, 0);
        e.as_mut_ptr() as usize
    })
}
fn shortest(edges: &mut [u32], nodes: usize, start: usize, end: usize) -> usize {
    if start >= nodes || end >= nodes || nodes > 1_000_000 || edges.is_empty() {
        return 0;
    }
    let mut first = vec![usize::MAX; nodes];
    let mut next = Vec::with_capacity(edges.len() / 3);
    for (i, e) in edges.as_chunks::<3>().0.iter().enumerate() {
        let u = e[0] as usize;
        if u >= nodes || e[1] as usize >= nodes || e[2] == 0 {
            return 0;
        }
        next.push(first[u]);
        first[u] = i;
    }
    let mut costs = vec![u64::MAX; nodes];
    let mut parent = vec![0u32; nodes];
    let mut q = BinaryHeap::new();
    costs[start] = 0;
    q.push(Reverse((0u64, start)));
    while let Some(Reverse((cost, u))) = q.pop() {
        if cost != costs[u] {
            continue;
        }
        if u == end {
            let mut v = u;
            let mut n = 0;
            loop {
                edges[n] = v as u32;
                n += 1;
                if v == start {
                    break;
                }
                v = parent[v] as usize;
            }
            edges[..n].reverse();
            return n;
        }
        let mut i = first[u];
        while i != usize::MAX {
            let v = edges[i * 3 + 1] as usize;
            let d = cost + edges[i * 3 + 2] as u64;
            if d < costs[v] {
                costs[v] = d;
                parent[v] = u as u32;
                q.push(Reverse((d, v)));
            }
            i = next[i];
        }
    }
    0
}
#[no_mangle]
pub extern "C" fn road_path(nodes: usize, start: usize, end: usize) -> usize {
    EDGES.with_borrow_mut(|e| shortest(e, nodes, start, end))
}
#[test]
fn directed_detour() {
    let mut edges = [0, 1, 9, 0, 2, 2, 2, 1, 2];
    assert_eq!(shortest(&mut edges, 3, 1, 0), 0);
    assert_eq!(shortest(&mut edges, 3, 0, 1), 3);
    assert_eq!(&edges[..3], &[0, 2, 1]);
}
