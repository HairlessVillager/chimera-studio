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
    let (req, a) = one_phrase(serde_json::json!({"pitch": [[0.5, 50], [1.5, -50]], "jaw": [[1, 0.2]]}));
    let b = render(&req);
    assert_eq!(a.audio, b.audio);
}

#[test]
fn the_pitch_lane_bends_the_sung_pitch() {
    let (_, base) = one_phrase(serde_json::json!({}));
    let (_, up) = one_phrase(serde_json::json!({"pitch": [[0, 100], [4, 100]]}));
    let h = held(&base);
    let ratio = mean(&up.f0[h.clone()]) / mean(&base.f0[h]);
    assert!((ratio - 2f64.powf(1.0 / 12.0)).abs() < 0.004, "ratio {ratio}");
}

#[test]
fn the_loudness_lane_changes_the_level() {
    // upward the voice's output limiter (0.75) holds the level and a harder breath mostly changes
    // the tone, so the level is checked downward
    let (_, base) = one_phrase(serde_json::json!({}));
    let (_, soft) = one_phrase(serde_json::json!({"loudness": [[0, -50], [4, -50]]}));
    let h = held(&base);
    let gain = mean(&soft.level[h.clone()]) / mean(&base.level[h]);
    assert!(gain < 0.7, "gain {gain}");
}

#[test]
fn an_articulator_lane_offsets_the_articulator() {
    let (_, base) = one_phrase(serde_json::json!({}));
    let (_, open) = one_phrase(serde_json::json!({"jaw": [[0, 0.3], [4, 0.3]]}));
    let j = ArticKey::Jaw.index();
    let h = held(&base);
    let d = mean(&open.artic[j][h.clone()]) - mean(&base.artic[j][h]);
    assert!((d - 0.3).abs() < 0.03, "jaw moved {d}");
}

/// The override gestures reproduce the plan's own targets (upstream's blend, as `plan_target`
/// copies it): with a negligible offset, the articulators follow the plan as before.
#[test]
fn overrides_with_no_offset_follow_the_plan() {
    let p: Project = serde_json::from_value(serde_json::json!({
        "bpm": 100,
        "notes": [
            {"start": 0, "len": 1, "midi": 57, "lyric": "你"},
            {"start": 1, "len": 1, "midi": 59, "lyric": "好"},
            {"start": 2, "len": 1, "midi": 60, "lyric": "吗"},
            {"start": 3, "len": 1, "midi": 62, "lyric": "想"}
        ]
    }))
    .unwrap();
    let lex = common::lexicon();
    let base = render(&analyze(&p, &lex).phrases[0].request);
    let mut q = p.clone();
    for k in ["jaw", "tbX", "tbY", "ttY", "lipAp", "velum"] {
        q.curves.insert(k.into(), vec![[0.0, 1e-9], [4.0, 1e-9]]);
    }
    let over = render(&analyze(&q, &lex).phrases[0].request);
    assert!(over.overrides > 0);
    for k in [ArticKey::Jaw, ArticKey::TbX, ArticKey::TbY, ArticKey::TtY, ArticKey::LipAp, ArticKey::Velum] {
        let (a, b) = (&base.artic[k.index()], &over.artic[k.index()]);
        let worst = a.iter().zip(b).map(|(x, y)| (x - y).abs()).fold(0.0f32, f32::max);
        assert!(worst < 0.05, "{}: off by {worst}", k.name());
    }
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
    let (_, fast) = one_phrase(serde_json::json!({"vibrato": [[0, 60], [4, 60]], "vibratoRate": [[0, 3], [4, 3]]}));
    let (ptp, hz) = wobble(&slow);
    assert!((100.0..140.0).contains(&ptp), "60 cents deep swings {ptp} cents peak to peak");
    assert!((5.0..7.0).contains(&hz), "6 Hz vibrato at {hz} Hz");
    let (_, hz) = wobble(&fast);
    assert!((8.0..10.0).contains(&hz), "9 Hz vibrato at {hz} Hz");
}
