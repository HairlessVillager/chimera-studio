//! Parameter curves: piecewise-linear points. Outside its first and last point a curve fades to 0
//! over [`FADE`], so a stroke drawn over part of a song changes only that part, without a step.

/// Fade (s) from a curve's end points to 0.
pub const FADE: f64 = 0.03;
/// Spacing (s) of a phrase's curve samples (see [`Curve::resample`]).
pub const STEP: f64 = 0.005;

/// Points (time, value), sorted by time. Time is in whatever unit the caller uses consistently.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Curve {
    pts: Vec<[f64; 2]>,
}

impl Curve {
    /// A curve from points in any order; non-finite points are dropped, and of points at the same
    /// time the last one given wins.
    pub fn new(points: &[[f64; 2]]) -> Curve {
        let mut pts: Vec<[f64; 2]> = points.iter().copied().filter(|p| p[0].is_finite() && p[1].is_finite()).collect();
        pts.sort_by(|a, b| a[0].total_cmp(&b[0]));
        let mut out: Vec<[f64; 2]> = Vec::with_capacity(pts.len());
        for p in pts {
            match out.last_mut() {
                Some(last) if last[0] == p[0] => *last = p,
                _ => out.push(p),
            }
        }
        Curve { pts: out }
    }

    pub fn points(&self) -> &[[f64; 2]] {
        &self.pts
    }

    pub fn is_empty(&self) -> bool {
        self.pts.is_empty() || self.pts.iter().all(|p| p[1] == 0.0)
    }

    /// Where the curve can be non-zero (with its fades), if anywhere. `fade` is [`FADE`] in the
    /// curve's time unit.
    pub fn span(&self, fade: f64) -> Option<(f64, f64)> {
        if self.is_empty() {
            return None;
        }
        Some((self.pts[0][0] - fade, self.pts[self.pts.len() - 1][0] + fade))
    }

    /// The value at `t`, with the end fades `fade` long (in the curve's time unit).
    pub fn at(&self, t: f64, fade: f64) -> f64 {
        let p = &self.pts;
        let Some(first) = p.first() else { return 0.0 };
        let last = p[p.len() - 1];
        if t <= first[0] {
            let u = (first[0] - t) / fade;
            return if u >= 1.0 { 0.0 } else { first[1] * (1.0 - u) };
        }
        if t >= last[0] {
            let u = (t - last[0]) / fade;
            return if u >= 1.0 { 0.0 } else { last[1] * (1.0 - u) };
        }
        // the segment [i-1, i] holding t
        let i = p.partition_point(|q| q[0] <= t);
        let (a, b) = (p[i - 1], p[i]);
        a[1] + (b[1] - a[1]) * (t - a[0]) / (b[0] - a[0])
    }

    /// The curve over a phrase's own time `[0, len]` s, sampled every [`STEP`] from its 0
    /// (`time_of(t)`: the curve's time at the phrase's time t), with the points a straight line
    /// through their neighbours would give dropped, and the zeros beyond the first and last non-zero
    /// values but one. The result depends only on the curve's values at those samples, so a
    /// phrase's render request (and its cache entry) changes only when its own part of a curve does.
    /// None if the curve is 0 there.
    pub fn resample(&self, len: f64, fade: f64, time_of: impl Fn(f64) -> f64) -> Option<Vec<[f64; 2]>> {
        let n = (len / STEP).ceil().max(0.0) as usize;
        let v: Vec<f64> = (0..=n).map(|k| self.at(time_of(k as f64 * STEP), fade)).collect();
        let first = v.iter().position(|x| *x != 0.0)?;
        let last = v.iter().rposition(|x| *x != 0.0)?;
        let (a, b) = (first.saturating_sub(1), (last + 1).min(n));
        let mut out: Vec<(usize, f64)> = Vec::new();
        for k in a..=b {
            if k > a && k < b {
                let (pk, pv) = out[out.len() - 1];
                let line = pv + (v[k + 1] - pv) * (k - pk) as f64 / (k + 1 - pk) as f64;
                if (line - v[k]).abs() <= 1e-12 * v[k].abs().max(1.0) {
                    continue;
                }
            }
            out.push((k, v[k]));
        }
        Some(out.into_iter().map(|(k, x)| [k as f64 * STEP, x]).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interpolates_and_fades_to_zero() {
        let c = Curve::new(&[[1.0, 10.0], [2.0, 20.0]]);
        let near = |a: f64, b: f64| assert!((a - b).abs() < 1e-9, "{a} != {b}");
        near(c.at(1.5, 0.1), 15.0);
        near(c.at(0.95, 0.1), 5.0);
        near(c.at(0.8, 0.1), 0.0);
        near(c.at(2.05, 0.1), 10.0);
        near(c.at(3.0, 0.1), 0.0);
    }

    #[test]
    fn a_resample_follows_the_curve() {
        let c = Curve::new(&[[1.0, 0.0], [2.0, 4.0], [3.0, -2.0], [4.0, 0.0]]);
        let r = Curve::new(&c.resample(2.0, 0.03, |t| t + 1.5).unwrap());
        for k in 0..=200 {
            let t = k as f64 * 0.01;
            assert!((r.at(t, 0.03) - c.at(t + 1.5, 0.03)).abs() < 1e-9, "at {t}");
        }
        // straight runs are two points, not one per sample
        assert!(r.points().len() < 8, "{:?}", r.points());
        assert!(c.resample(1.0, 0.03, |t| t + 10.0).is_none());
    }

    #[test]
    fn a_resample_ignores_what_lies_outside() {
        // equal on [4, 6]; b has more points elsewhere
        let a = Curve::new(&[[0.0, 0.0], [1.0, 2.0], [2.0, 0.0], [3.0, 0.0], [5.0, 1.0], [7.0, 0.0]]);
        let b = Curve::new(&[[0.0, 0.0], [1.0, 2.0], [2.0, 0.0], [2.5, 5.0], [3.0, 0.0], [5.0, 1.0], [7.0, 0.0], [9.0, 4.0]]);
        assert_eq!(a.resample(2.0, 0.03, |t| t + 4.0), b.resample(2.0, 0.03, |t| t + 4.0));
        // zero up to the range, then the same: equal too
        let c = Curve::new(&[[3.0, 0.0], [5.0, 1.0], [7.0, 0.0]]);
        let d = Curve::new(&[[-1.0, 3.0], [2.5, 0.0], [3.0, 0.0], [5.0, 1.0], [7.0, 0.0]]);
        assert_eq!(c.resample(5.0, 0.03, |t| t + 2.8), d.resample(5.0, 0.03, |t| t + 2.8));
    }
}
