//! Sing one phrase on a fresh voice, with its curves applied.
//!
//! How each lane reaches the engine without changing upstream:
//! - **pitch**: the voice's public `bend` (a ratio on whatever the plan sings), set every control step;
//! - **loudness, tension, breathiness, brightness, vibrato depth and rate**: `set_source`, every
//!   control step they change. The plan's vibrato gestures are removed (they'd override the depth
//!   on held vowels), so the voice's vibrato is the lanes' alone: none where nothing is drawn. The
//!   glottis makes it (not `bend`, whose pitch glide would flatten a 6 Hz wobble).
//!   The voice runs a control step every 64 output samples, so rendering in 64-sample chunks puts
//!   each change on a control step;
//! - **articulators**: the voice blends each articulator's target from the plan's gestures (a
//!   weighted mean). This adds "override" gestures, one every few ms, of a strength far above the
//!   plan's, whose target is the plan's own blended target there (from upstream's public
//!   `GestureScore::blend`) plus the lane's offset. Neighbouring overrides' cosine ramps sum to 1,
//!   so the target follows "plan + offset" smoothly, and the articulator still moves to it with its
//!   own dynamics (no jumps).

use crate::curves::{Curve, FADE};
use crate::params::{self, artic_lane};
use crate::project::VoiceSettings;
use chimera::anatomy::human::{ArticKey, BodyMix, N_ARTIC, rest_tip};
use chimera::control::articulators::artic_spec;
use chimera::control::score::{ControlKey, Gesture, GestureScore, Targets};
use chimera::math::{clamp, midi_to_hz, pow};
use chimera::phonetics::PlannedSegment;
use chimera::phonetics::sing::{SongOptions, SungNote, plan_song};
use chimera::voice::human_voice::{HumanVoice, SourcePatch, oversample_for};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Time (s) from a request's 0 to its first beat: room for the onset consonants and the breath.
pub const LEAD: f64 = 0.5;
/// Time (s) rendered after the phrase's plan ends (the voice dies away).
pub const TAIL: f64 = 0.4;
/// Output samples per chunk: one control step of the voice.
pub const CHUNK: usize = 64;
/// Output samples per recorded frame of the curves.
pub const HOP: usize = 512;
/// Strength of an override gesture (a plan's gestures sum to tens at most).
const OVERRIDE_STRENGTH: f64 = 1e4;
/// Spacing (s) of the override gestures, at best: well under the articulators' fastest time constant.
const OVERRIDE_STEP: f64 = 0.005;
/// The same for the tongue tip (only where the plan places it: see `TIP_FROM`).
const TIP_STEP: f64 = 0.002;

/// Everything one phrase's sound depends on. Equal requests render equal samples.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderRequest {
    pub fs: f64,
    pub body: BodyMix,
    pub bpm: f64,
    pub voice: VoiceSettings,
    pub notes: Vec<SungNote>,
    /// lane id → points (s from the request's 0, value)
    pub curves: BTreeMap<String, Vec<[f64; 2]>>,
}

/// A rendered phrase: its audio, and what the voice did, frame by frame.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rendered {
    #[serde(skip)]
    pub audio: Vec<f32>,
    /// frames per second of the arrays below
    pub rate: f64,
    /// pitch sung (Hz)
    pub f0: Vec<f32>,
    /// voicing 0..1
    pub voicing: Vec<f32>,
    /// output RMS over each frame
    pub level: Vec<f32>,
    /// articulator positions, by articulator (in `ArticKey::ALL` order)
    pub artic: Vec<Vec<f32>>,
    /// the phonemes and their times (s from the request's 0)
    pub segments: Vec<PlannedSegment>,
    /// override gestures added for articulator lanes
    pub overrides: usize,
}

/// The plan's blended target for one articulator at `t`, as the voice computes it with `base` as the
/// performer's posture (see upstream `ArticulatorBank::step`).
fn plan_target(score: &GestureScore, k: ArticKey, t: f64, base: f64) -> f64 {
    let b = score.blend(ControlKey::Artic(k), t);
    if b.weight <= 0.0 {
        return base;
    }
    if k == ArticKey::Velum {
        base + b.weight.min(2.0) / 2.0 * (b.value - base)
    } else {
        (base * 0.05 + b.value * b.weight) / (0.05 + b.weight)
    }
}

fn is_tip(k: ArticKey) -> bool {
    k == ArticKey::TtX || k == ArticKey::TtY
}

/// The plan's weight on the tongue tip from which a tip lane takes effect, and the weight where it
/// takes full effect. Below it, the voice's tip rests behind the lower teeth (`tip_free`, upstream's
/// default), following the jaw's and tongue body's positions; this crate can't reproduce that
/// posture exactly (upstream's contact constraint isn't public), so it leaves the resting tip to the
/// voice. A tip lane therefore shapes the tip where the plan places it (t d n l s ʂ ...), and the jaw
/// and tongue-body lanes still carry the resting tip with them.
const TIP_FROM: f64 = 0.5;
const TIP_FULL: f64 = 1.0;

fn smoothstep(a: f64, b: f64, x: f64) -> f64 {
    let u = clamp((x - a) / (b - a), 0.0, 1.0);
    u * u * (3.0 - 2.0 * u)
}

/// The base posture the voice blends the plan with, for one articulator at `t` (see `TIP_FROM` for
/// the tongue tip, whose base is estimated from the jaw's and tongue body's targets).
fn posture(score: &GestureScore, curves: &[(ArticKey, Curve)], k: ArticKey, t: f64, base: &[f64; N_ARTIC]) -> f64 {
    if !is_tip(k) {
        return base[k.index()];
    }
    let target = |k: ArticKey| {
        let d = curves.iter().find(|(c, _)| *c == k).map_or(0.0, |(_, c)| c.at(t, FADE));
        let s = artic_spec(k);
        clamp(plan_target(score, k, t, base[k.index()]) + d, s.min, s.max)
    };
    let tip = rest_tip(target(ArticKey::Jaw), target(ArticKey::TbX), target(ArticKey::TbY));
    if k == ArticKey::TtX { tip.x } else { tip.y }
}

/// Override gestures for the articulator lanes (see the module docs).
fn overrides(plan: &[Gesture], curves: &[(ArticKey, Curve)], base: &[f64; N_ARTIC], end: f64) -> Vec<Gesture> {
    if curves.is_empty() {
        return Vec::new();
    }
    let mut score = GestureScore::new();
    score.add_all(plan);
    let spans: Vec<(ArticKey, &Curve, f64, f64)> = curves
        .iter()
        .filter_map(|(k, c)| c.span(FADE).map(|(a, b)| (*k, c, a.max(0.0), b.min(end))))
        .filter(|s| s.3 > s.2)
        .collect();
    // keep the score within its capacity, coarsening the steps if a lot is drawn
    let budget = (GestureScore::CAPACITY - plan.len()).saturating_sub(256) as f64;
    let total: f64 = spans.iter().map(|s| s.3 - s.2).sum();
    let coarse = (total / budget.max(1.0)).max(0.0);
    let mut out = Vec::new();
    for (k, c, a, b) in spans {
        // the tip closes and releases fastest (~70 cm/s): it gets finer steps
        let step = (if is_tip(k) { TIP_STEP } else { OVERRIDE_STEP }).max(coarse);
        let spec = artic_spec(k);
        let n = ((b - a) / step).ceil() as usize;
        for i in 0..=n {
            let t = a + i as f64 * step;
            let mut d = c.at(t, FADE);
            if is_tip(k) {
                let w = score.blend(ControlKey::Artic(k), t).weight;
                if w < TIP_FROM {
                    continue;
                }
                d *= smoothstep(TIP_FROM, TIP_FULL, w);
            }
            let target = clamp(plan_target(&score, k, t, posture(&score, curves, k, t, base)) + d, spec.min, spec.max);
            out.push(Gesture::new(t, t, step, step, OVERRIDE_STRENGTH, Targets::default().with(k, target)));
        }
    }
    out
}

/// Vibrato depth limit (cents).
const MAX_VIBRATO: f64 = 300.0;
/// Vibrato rate limits (Hz).
const MIN_RATE: f64 = 1.0;
const MAX_RATE: f64 = 12.0;

/// The plan without its vibrato: every vibrato target dropped, and gestures left with none dropped.
fn without_vibrato(gestures: &[Gesture]) -> Vec<Gesture> {
    gestures
        .iter()
        .filter_map(|g| {
            let mut g = g.clone();
            g.targets.remove(ControlKey::VIBRATO);
            (!g.targets.is_empty()).then_some(g)
        })
        .collect()
}

/// The source settings at `t`: the voice's own, offset by the source lanes.
fn source_at(v: &VoiceSettings, lanes: &[(&'static str, Curve)], t: f64) -> (SourcePatch, f64) {
    let at = |id: &str| lanes.iter().find(|(k, _)| *k == id).map_or(0.0, |(_, c)| c.at(t, FADE));
    let loud = clamp(at(params::LOUDNESS), -100.0, 100.0);
    let patch = SourcePatch {
        pressure: Some(v.pressure * (1.0 + loud / 100.0)),
        tension: Some(clamp(v.tension + at(params::TENSION), 0.0, 1.0)),
        breathiness: Some(clamp(v.breathiness + at(params::BREATHINESS), 0.0, 1.0)),
        brightness: Some(clamp(v.brightness + at(params::BRIGHTNESS), 0.0, 1.0)),
        vibrato_depth: Some(clamp(at(params::VIBRATO), 0.0, MAX_VIBRATO)),
        vibrato_rate: Some(clamp(v.vibrato_rate + at(params::VIBRATO_RATE), MIN_RATE, MAX_RATE)),
        ..Default::default()
    };
    (patch, pow(2.0, at(params::PITCH) / 1200.0))
}

/// Render one phrase.
pub fn render(req: &RenderRequest) -> Rendered {
    chimera::init();
    let fs = req.fs;
    let body = BodyMix::new(req.body.female, req.body.child);
    let mut v = HumanVoice::new(fs, body.body(), oversample_for(fs));
    let vs = &req.voice;
    let first = req.notes.first().map_or(220.0, |n| midi_to_hz(n.midi));
    v.set_source(&SourcePatch {
        f0: Some(first),
        voiced: Some(true),
        pressure: Some(vs.pressure),
        tension: Some(vs.tension),
        breathiness: Some(vs.breathiness),
        brightness: Some(vs.brightness),
        roughness: Some(vs.roughness),
        vibrato_depth: Some(0.0),
        vibrato_rate: Some(clamp(vs.vibrato_rate, MIN_RATE, MAX_RATE)),
        ..Default::default()
    });

    let plan = if req.notes.is_empty() { Default::default() } else { plan_song(&req.notes, &SongOptions { body, bpm: req.bpm, t0: LEAD, vibrato: 0.0 }) };
    let end = plan.end + TAIL;

    let mut source_lanes: Vec<(&'static str, Curve)> = Vec::new();
    let mut artic_lanes: Vec<(ArticKey, Curve)> = Vec::new();
    for (id, pts) in &req.curves {
        let c = Curve::new(pts);
        if c.is_empty() {
            continue;
        }
        if let Some(k) = params::SOURCE_LANES.iter().find(|s| **s == id.as_str()) {
            source_lanes.push((k, c));
        } else if let Some(k) = artic_lane(id) {
            artic_lanes.push((k, c));
        }
    }
    let base = v.artic.target.to_array();
    let extra = overrides(&plan.gestures, &artic_lanes, &base, end);
    let mut gestures = without_vibrato(&plan.gestures);
    gestures.extend_from_slice(&extra);
    v.schedule(&gestures);

    let n = (fs * end).round().max(0.0) as usize;
    let mut out = Rendered { audio: vec![0.0; n], rate: fs / HOP as f64, artic: vec![Vec::new(); N_ARTIC], segments: plan.segments, overrides: extra.len(), ..Default::default() };
    let mut applied: Option<SourcePatch> = None;
    let mut acc = 0.0f64;
    let mut pos = 0;
    while pos < n {
        if !source_lanes.is_empty() {
            let (patch, bend) = source_at(vs, &source_lanes, pos as f64 / fs);
            if applied != Some(patch) {
                v.set_source(&patch);
                applied = Some(patch);
            }
            v.bend = bend;
        }
        let m = CHUNK.min(n - pos);
        v.render(&mut out.audio[pos..pos + m]);
        for x in &out.audio[pos..pos + m] {
            acc += (*x as f64) * (*x as f64);
        }
        pos += m;
        if pos % HOP == 0 {
            out.f0.push(v.glottis.f0_now as f32);
            out.voicing.push(v.glottis.voicing as f32);
            out.level.push((acc / HOP as f64).sqrt() as f32);
            acc = 0.0;
            for (k, x) in ArticKey::ALL.iter().zip(out.artic.iter_mut()) {
                x.push(v.artic.x.get(*k) as f32);
            }
        }
    }
    out
}

/// Mix rendered phrases onto one timeline: `(start s, audio)` pairs → samples from `origin` s.
pub fn mix(fs: f64, origin: f64, parts: &[(f64, &[f32])]) -> Vec<f32> {
    let end = parts.iter().map(|(s, a)| ((s - origin) * fs).round() as i64 + a.len() as i64).max().unwrap_or(0).max(0) as usize;
    let mut out = vec![0.0f32; end];
    for (s, a) in parts {
        let off = ((s - origin) * fs).round() as i64;
        for (i, x) in a.iter().enumerate() {
            let j = off + i as i64;
            if j >= 0 {
                out[j as usize] += *x;
            }
        }
    }
    out
}
