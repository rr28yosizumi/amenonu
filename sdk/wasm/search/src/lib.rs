//! One allocation per layer. Each median stores the envelope of its subtree.
//! JS fills records [west,south,east,north,ordinal, ...subtree] in normalized Mercator.
use std::cell::RefCell;
type Row = [f64; 9];
type Bounds = [f64; 4];
const LEAF: usize = 16;

fn build(rows: &mut [Row], axis: usize) -> Bounds {
    let m = rows.len() / 2;
    if rows.len() <= LEAF {
        let mut b = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for r in rows.iter() {
            for i in 0..2 {
                b[i] = b[i].min(r[i]);
                b[i + 2] = b[i + 2].max(r[i + 2]);
            }
        }
        return b;
    }
    let (left, p, right) = rows.select_nth_unstable_by(m, |a, b| {
        (a[axis] + a[axis + 2]).total_cmp(&(b[axis] + b[axis + 2]))
    });
    let a = build(left, 1 - axis);
    let b = build(right, 1 - axis);
    for i in 0..2 {
        p[5 + i] = p[i].min(a[i]).min(b[i]);
        p[7 + i] = p[i + 2].max(a[i + 2]).max(b[i + 2]);
    }
    [p[5], p[6], p[7], p[8]]
}
fn overlaps(b: &[f64], q: &Bounds) -> bool {
    b[0] <= q[2] && b[1] <= q[3] && b[2] >= q[0] && b[3] >= q[1]
}
fn visit(rows: &[Row], q: &Bounds, out: &mut Vec<u32>) {
    if rows.len() <= LEAF {
        for r in rows {
            if overlaps(r, q) {
                out.push(r[4] as u32)
            }
        }
        return;
    }
    let m = rows.len() / 2;
    let p = &rows[m];
    if !overlaps(&p[5..], q) {
        return;
    }
    if overlaps(p, q) {
        out.push(p[4] as u32)
    }
    visit(&rows[..m], q, out);
    visit(&rows[m + 1..], q, out);
}

thread_local! {
    static TREE:RefCell<Vec<Row>>=const {RefCell::new(Vec::new())};
    static HITS:RefCell<Vec<u32>>=const {RefCell::new(Vec::new())};
}
#[no_mangle]
pub extern "C" fn allocate(n: usize) -> *mut Row {
    TREE.with_borrow_mut(|v| {
        v.resize(n, [0.; 9]);
        v.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn organize() {
    TREE.with_borrow_mut(|v| {
        build(v, 0);
    });
}
#[no_mangle]
pub extern "C" fn query(w: f64, s: f64, e: f64, n: f64) -> usize {
    HITS.with_borrow_mut(|out| {
        out.clear();
        TREE.with_borrow(|v| visit(v, &[w, s, e, n], out));
        out.len()
    })
}
#[no_mangle]
pub extern "C" fn results() -> *const u32 {
    HITS.with_borrow(|v| v.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_scan() {
        for count in [0, 1, 16, 17, 4096] {
            let mut rows: Vec<Row> = (0..count)
                .map(|i| {
                    let x = (i * 23 % 100) as f64;
                    let y = (i * 83 % 103) as f64;
                    [x, y, x + 2., y + 1., i as f64, 0., 0., 0., 0.]
                })
                .collect();
            let original = rows.clone();
            build(&mut rows, 0);
            for i in 0..110 {
                let q = [i as f64, 10., i as f64 + 3., 80.];
                let mut hits = vec![];
                visit(&rows, &q, &mut hits);
                hits.sort_unstable();
                assert_eq!(
                    hits,
                    original
                        .iter()
                        .filter(|r| overlaps(&r[..4], &q))
                        .map(|r| r[4] as u32)
                        .collect::<Vec<_>>()
                );
            }
        }
    }
}
