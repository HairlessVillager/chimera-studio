//! Parameter curves: absolute values at points, piecewise linear between them. A curve only exists
//! between its first and last point; outside it fades in/out over [`FADE`] (a lane with no curve
//! there leaves the voice's own setting in charge).

/// Fade (s) from a curve's end points to "no curve".
pub const FADE: f64 = 0.03;

/// Points (time, absolute value), sorted by time. Time is in whatever unit the caller uses
/// consistently.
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
        self.pts.is_empty()
    }

    /// Where the curve can apply (with its fades), if anywhere. `fade` is [`FADE`] in the curve's
    /// time unit.
    pub fn span(&self, fade: f64) -> Option<(f64, f64)> {
        let first = *self.pts.first()?;
        let last = *self.pts.last()?;
        Some((first[0] - fade, last[0] + fade))
    }

    /// The absolute value at `t`; the first/last value is held outside the points.
    pub fn value(&self, t: f64) -> f64 {
        let Some(first) = self.pts.first() else { return 0.0 };
        let last = self.pts[self.pts.len() - 1];
        if t <= first[0] {
            return first[1];
        }
        if t >= last[0] {
            return last[1];
        }
        let i = self.pts.partition_point(|q| q[0] <= t);
        let (a, b) = (self.pts[i - 1], self.pts[i]);
        a[1] + (b[1] - a[1]) * (t - a[0]) / (b[0] - a[0])
    }

    /// How strongly the curve applies at `t`: 1 between its points, fading to 0 over `fade` outside.
    pub fn weight(&self, t: f64, fade: f64) -> f64 {
        let Some(first) = self.pts.first() else { return 0.0 };
        let last = self.pts[self.pts.len() - 1];
        if t < first[0] {
            if fade <= 0.0 {
                0.0
            } else {
                ((t - (first[0] - fade)) / fade).clamp(0.0, 1.0)
            }
        } else if t > last[0] {
            if fade <= 0.0 {
                0.0
            } else {
                (((last[0] + fade) - t) / fade).clamp(0.0, 1.0)
            }
        } else {
            1.0
        }
    }

    /// The part of the curve that can affect `[lo, hi]`: the points inside, plus an interpolated
    /// point at each boundary the curve crosses. None if it doesn't reach the range. The time unit
    /// is the curve's own.
    pub fn clip(&self, lo: f64, hi: f64) -> Option<Vec<[f64; 2]>> {
        let first = *self.pts.first()?;
        let last = *self.pts.last()?;
        if last[0] < lo || first[0] > hi {
            return None;
        }
        let mut out: Vec<[f64; 2]> = Vec::new();
        if lo <= first[0] {
            out.push(first);
        } else {
            out.push([lo, self.value(lo)]);
        }
        for p in &self.pts {
            if p[0] > lo && p[0] < hi {
                out.push(*p);
            }
        }
        if hi >= last[0] {
            out.push(last);
        } else {
            out.push([hi, self.value(hi)]);
        }
        out.sort_by(|a, b| a[0].total_cmp(&b[0]));
        out.dedup_by(|a, b| a[0] == b[0]);
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holds_the_ends_and_interpolates() {
        let c = Curve::new(&[[1.0, 10.0], [2.0, 20.0]]);
        assert_eq!(c.value(0.5), 10.0);
        assert_eq!(c.value(1.5), 15.0);
        assert_eq!(c.value(3.0), 20.0);
        assert_eq!(c.weight(1.5, 0.1), 1.0);
        assert!((c.weight(0.95, 0.1) - 0.5).abs() < 1e-9);
        assert_eq!(c.weight(0.8, 0.1), 0.0);
        assert!((c.weight(2.05, 0.1) - 0.5).abs() < 1e-9);
        assert_eq!(c.weight(3.0, 0.1), 0.0);
    }

    #[test]
    fn clips_to_the_range_with_boundary_points() {
        let c = Curve::new(&[[0.0, 1.0], [1.0, 2.0], [2.0, 3.0], [3.0, 4.0]]);
        let part = c.clip(0.5, 2.5).unwrap();
        assert_eq!(part, vec![[0.5, 1.5], [1.0, 2.0], [2.0, 3.0], [2.5, 3.5]]);
        // a range inside one segment
        let part = c.clip(1.25, 1.75).unwrap();
        assert_eq!(part, vec![[1.25, 2.25], [1.75, 2.75]]);
        // the whole curve
        assert_eq!(c.clip(-1.0, 5.0).unwrap().len(), 4);
        // no overlap
        assert!(c.clip(4.0, 5.0).is_none());
    }

    #[test]
    fn a_single_point_is_a_short_blip() {
        let c = Curve::new(&[[1.0, 5.0]]);
        assert_eq!(c.value(0.0), 5.0);
        assert_eq!(c.weight(1.0, FADE), 1.0);
        assert!(c.weight(1.0 + FADE, FADE) <= 1e-9);
        assert_eq!(c.clip(0.5, 1.5).unwrap(), vec![[1.0, 5.0]]);
    }
}
