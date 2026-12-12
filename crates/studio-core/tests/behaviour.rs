//! What the editor promises, checked on the real engine. These also guard the assumptions this
//! crate makes about upstream's internals (see UPSTREAM.md): when an upstream update breaks one,
//! a test here fails instead of the curves drifting silently.

mod common;

use chimera::anatomy::human::ArticKey;
use studio_core::{Project, RenderRequest, Rendered, analyze, render};

fn project(curves: serde_json::Value) -> Project {
    serde_json::from_value(serde_json::json!({
        "bpm": 90,
        "notes": [
            {"start": 0, "len": 2, "midi": 57, "lyric": "啊"},
            {"start": 2, "len": 2, "midi": 59, "lyric": "啊"}
        ],
        "curves": curves
    }))
    .unwrap()
}

fn one_phrase(curves: serde_json::Value) -> (RenderRequest, Rendered) {
    let a = analyze(&project(curves), &common::lexicon());
    assert_eq!(a.phrases.len(), 1);
    let req = a.phrases[0].request.clone();
    let r = render(&req);
    (req, r)
}

/// Frames inside the first note's held vowel (request time 0.5 s is its beat; it lasts 1.33 s).
fn held(r: &Rendered) -> std::ops::Range<usize> {
    let f = |t: f64| (t * r.rate) as usize;
    f(1.0)..f(1.6)
}

fn mean(x: &[f32]) -> f64 {
    x.iter().map(|v| *v as f64).sum::<f64>() / x.len() as f64
}

#[test]
fn phrases_split_at_rests_and_words_read_across_notes() {
    let p: Project = serde_json::from_value(serde_json::json!({
        "bpm": 120,
        "notes": [
            {"start": 0, "len": 1, "midi": 60, "lyric": "银"},
            {"start": 1, "len": 1, "midi": 62, "lyric": "行"},
            {"start": 3, "len": 1, "midi": 64, "lyric": "hao3"},
            {"start": 4, "len": 1, "midi": 64, "lyric": "-"}
        ]
    }))
    .unwrap();
    let a = analyze(&p, &common::lexicon());
    assert_eq!(a.phrases.len(), 2);
    assert_eq!(a.phrases[0].notes, vec![0, 1]);
    assert_eq!(a.notes[0].pinyin, "yin2");
    assert_eq!(a.notes[1].pinyin, "hang2", "行 in 银行 is hang, not xing");
    assert_eq!(a.notes[2].phrase, 1);
    assert_eq!(a.phrases[1].request.notes[1].syl.melisma, Some(true));
    assert!(a.warnings.is_empty(), "{:?}", a.warnings);
}

#[test]
fn equal_requests_render_equal_samples() {
    let (req, a) = one_phrase(serde_json::json!({"pitch": [[0.5, 58], [1.5, 56]], "jaw": [[1, 1.5]]}));
    let b = render(&req);
    assert_eq!(a.audio, b.audio);
}

#[test]
fn the_pitch_lane_sets_an_absolute_pitch() {
    let (_, base) = one_phrase(serde_json::json!({}));
    // the first note is midi 57; the curve says "sing midi 58" everywhere it is drawn
    let (_, up) = one_phrase(serde_json::json!({"pitch": [[0, 58], [4, 58]]}));
    let h = held(&base);
    let midi = 69.0 + 12.0 * (mean(&up.f0[h]) / 440.0).log2();
    assert!((midi - 58.0).abs() < 0.05, "sang midi {midi}");
}

#[test]
fn pitch_strokes_leave_the_gap_at_the_notes_pitch() {
    let mut p = project(serde_json::json!({}));
    p.pitch_strokes = vec![vec![[0.0, 65.0], [0.5, 65.0]], vec![[2.5, 67.0], [4.0, 67.0]]];
    let a = analyze(&p, &common::lexicon());
    let r = render(&a.phrases[0].request);
    let midi_at = |t: f64| 69.0 + 12.0 * (r.f0[(t * r.rate) as usize] as f64 / 440.0).log2();
    for (time, expected) in [(0.75, 65.0), (1.45, 57.0), (2.75, 67.0)] {
        let midi = midi_at(time);
        assert!((midi - expected).abs() < 0.5, "at {time}s expected {expected}, sang {midi}");
    }
}

#[test]
fn the_render_keeps_the_plans_own_values_for_the_default_line() {
    let (_, r) = one_phrase(serde_json::json!({"pitch": [[0, 58], [4, 58]]}));
    let h = held(&r);
    let midi = |f: &[f32]| 69.0 + 12.0 * (mean(f) / 440.0).log2();
    assert!((midi(&r.default_f0[h.clone()]) - 57.0).abs() < 1.0, "default pitch {}", midi(&r.default_f0[h.clone()]));
    assert_eq!(r.default_f0.len(), r.f0.len());
    assert_eq!(r.default_artic.len(), 17);
    assert_eq!(r.default_artic[0].len(), r.f0.len());
}

#[test]
fn the_pressure_lane_changes_the_level() {
    // upward the voice's output limiter (0.75) holds the level and a harder breath mostly changes
    // the tone, so the level is checked downward
    let (_, base) = one_phrase(serde_json::json!({}));
    let (_, soft) = one_phrase(serde_json::json!({"pressure": [[0, 4.5], [4, 4.5]]}));
    let h = held(&base);
    let gain = mean(&soft.level[h.clone()]) / mean(&base.level[h]);
    assert!(gain < 0.7, "gain {gain}");
}

#[test]
fn the_legacy_loudness_lane_matches_its_absolute_pressure() {
    let (_, legacy) = one_phrase(serde_json::json!({"loudness": [[0, 50], [4, 50]]}));
    let (_, absolute) = one_phrase(serde_json::json!({"pressure": [[0, 4.5], [4, 4.5]]}));
    assert!((mean(&legacy.level[held(&legacy)]) - mean(&absolute.level[held(&absolute)])).abs() < 1e-6);
}

#[test]
fn separated_parameter_strokes_only_apply_where_drawn() {
    let lanes = serde_json::json!({
        "pressure": [[[0.0, 4.5], [0.7, 4.5]], [[2.5, 6.0], [4.0, 6.0]]],
        "jaw": [[[0.0, 1.5], [0.7, 1.5]], [[2.5, 0.6], [4.0, 0.6]]]
    });
    let mut p = project(serde_json::json!({}));
    p.lane_strokes = serde_json::from_value(lanes).unwrap();
    let request = &analyze(&p, &common::lexicon()).phrases[0].request;
    let actual = render(request);
    // Compare both strokes and the gap against single-stroke reference renders.
    for (time, curves) in [
        (0.85, serde_json::json!({"pressure": [[0,4.5],[4,4.5]], "jaw": [[0,1.5],[4,1.5]]})),
        (1.55, serde_json::json!({})),
        (2.95, serde_json::json!({"pressure": [[0,6],[4,6]], "jaw": [[0,0.6],[4,0.6]]})),
    ] {
        let (_, reference) = one_phrase(curves);
        let frame = (time * actual.rate) as usize;
        let window = frame - 4..frame + 4;
        let jaw = ArticKey::Jaw.index();
        assert!((actual.artic[jaw][frame] - reference.artic[jaw][frame]).abs() < 0.05);
        let ratio = mean(&actual.level[window.clone()]) / mean(&reference.level[window]);
        assert!((0.85..1.15).contains(&ratio), "relative level at {time}s: {ratio}");
    }
}

#[test]
fn an_articulator_lane_sets_an_absolute_target() {
    let (_, base) = one_phrase(serde_json::json!({}));
    let (_, open) = one_phrase(serde_json::json!({"jaw": [[0, 1.5], [4, 1.5]]}));
    let j = ArticKey::Jaw.index();
    let h = held(&base);
    let m = mean(&open.artic[j][h]);
    assert!((m - 1.5).abs() < 0.2, "jaw at {m} cm");
}

/// How the f0 wobbles over the first note's held vowel, before it glides to the next: peak to
/// peak (cents), and cycles per second.
fn wobble(r: &Rendered) -> (f64, f64) {
    let f = |t: f64| (t * r.rate) as usize;
    let c: Vec<f64> = r.f0[f(0.9)..f(1.7)].iter().map(|x| 1200.0 * (*x as f64).log2()).collect();
    let m = c.iter().sum::<f64>() / c.len() as f64;
    let ptp = c.iter().fold(f64::MIN, |a, x| a.max(*x)) - c.iter().fold(f64::MAX, |a, x| a.min(*x));
    let crossings = c.windows(2).filter(|w| (w[0] - m).signum() != (w[1] - m).signum()).count();
    (ptp, crossings as f64 / 2.0 / 0.8)
}

#[test]
fn there_is_no_vibrato_unless_drawn() {
    let (_, r) = one_phrase(serde_json::json!({}));
    let (ptp, _) = wobble(&r);
    assert!(ptp < 25.0, "pitch wobbles {ptp} cents with no vibrato drawn");
}

#[test]
fn the_vibrato_lanes_set_its_depth_and_rate() {
    let (_, slow) = one_phrase(serde_json::json!({"vibrato": [[0, 60], [4, 60]]}));
    let (_, fast) = one_phrase(serde_json::json!({"vibrato": [[0, 60], [4, 60]], "vibratoRate": [[0, 9], [4, 9]]}));
    let (ptp, hz) = wobble(&slow);
    assert!((100.0..140.0).contains(&ptp), "60 cents deep swings {ptp} cents peak to peak");
    assert!((3.0..5.0).contains(&hz), "4 Hz vibrato at {hz} Hz");
    let (_, hz) = wobble(&fast);
    assert!((6.0..8.0).contains(&hz), "rate above maximum should produce 7 Hz vibrato at {hz} Hz");
}

/// How much the level jumps from frame to frame, against its mean: the shimmer the voice's own
/// roughness adds, plus whatever the vowel does.
fn frame_jump(r: &Rendered) -> f64 {
    let h = held(r);
    let x = &r.level[h];
    let m = mean(x);
    x.windows(2).map(|w| (w[1] - w[0]).abs() as f64).sum::<f64>() / (x.len() - 1) as f64 / m
}

#[test]
fn the_roughness_lane_adds_jitter_and_shimmer() {
    let (_, base) = one_phrase(serde_json::json!({}));
    let (_, rough) = one_phrase(serde_json::json!({"roughness": [[0, 1.0], [4, 1.0]]}));
    let (lo, hi) = (frame_jump(&base), frame_jump(&rough));
    assert!(hi > lo * 1.5, "level jumps {hi} at roughness 1 against {lo} at the voice's 0.1");
}
