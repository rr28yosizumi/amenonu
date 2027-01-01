//! Each sample is [cumulative metres, DEM metres]. The last eight slots
//! hold the result. The JS wrapper bounds and validates the samples.
use std::cell::RefCell;
thread_local! { static DATA: RefCell<Vec<f64>> = const {RefCell::new(Vec::new())}; }

#[no_mangle]
pub extern "C" fn allocate(n: usize) -> *mut f64 {
    if !(2..=8192).contains(&n) {
        return std::ptr::null_mut();
    }
    DATA.with(|d| {
        let mut v = d.borrow_mut();
        v.resize(n * 2 + 8, 0.);
        v.as_mut_ptr()
    })
}

fn compute(data: &[f64], eye: f64, target: f64, bend: f64) -> [f64; 8] {
    let len = data[data.len() - 2];
    let mut lo = data[1];
    let mut hi = lo;
    let mut length = 0.;
    let mut rise = 0.;
    let mut fall = 0.;
    let mut grade: f64 = 0.;
    let mut clearance = f64::INFINITY;
    let mut index = -1.;
    for i in 1..data.len() / 2 {
        let j = 2 * i;
        let dx = data[j] - data[j - 2];
        let h = data[j + 1];
        let dy = h - data[j - 1];
        lo = lo.min(h);
        hi = hi.max(h);
        length += (dx * dx + dy * dy).sqrt();
        rise += dy.max(0.);
        fall += (-dy).max(0.);
        grade = grade.max(dy.abs() / dx);
        if j + 2 < data.len() {
            let t = data[j] / len;
            let gap = (1. - t) * (data[1] + eye) + t * (data[data.len() - 1] + target)
                - h
                - bend * data[j] * (len - data[j]);
            if gap < clearance {
                clearance = gap;
                index = i as f64;
            }
        }
    }
    [lo, hi, length, rise, fall, grade * 100., clearance, index]
}
#[no_mangle]
pub extern "C" fn analyze(eye: f64, target: f64, bend: f64) {
    DATA.with(|d| {
        let mut v = d.borrow_mut();
        if v.len() < 12 {
            return;
        }
        let n = v.len() - 8;
        let stats = compute(&v[..n], eye, target, bend);
        v[n..].copy_from_slice(&stats);
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ridge() {
        let a = compute(&[0., 0., 3., 4., 6., 0.], 1., 1., 0.);
        assert_eq!(&a[..5], &[0., 4., 10., 4., 4.]);
        assert_eq!(&a[6..], &[-3., 1.]);
    }
    #[test]
    fn curvature() {
        let a = compute(
            &[0., 0., 5000., 0., 10000., 0.],
            1.6,
            1.6,
            1. / (2. * 6371008.8),
        );
        assert!((a[6] + 0.362).abs() < 0.001);
    }
    #[test]
    fn limits() {
        assert!(allocate(8193).is_null());
        assert!(!allocate(8192).is_null());
    }
    #[test]
    fn level() {
        let a = compute(&[0., 20., 1., 20., 2., 20.], 2., 2., 0.);
        assert_eq!(a[6], 2.);
    }
}
