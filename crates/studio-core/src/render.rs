//! Sing one phrase on a fresh voice, with its curves applied.
//!
//! Curves hold absolute values. Where a curve is drawn, its value replaces what the plan or the
//! voice settings would give; outside it, they do. How each lane reaches the engine without
//! changing upstream:
//! - **pitch**: F0 override gestures (one every few ms, strength far above the plan's) set the
//!   absolute pitch; the plan's own bends/vibrato still sing where the curve is absent. The voice's
//!   vibrato lane modulates on top of it;
//! - **pressure, tension, breathiness, brightness, roughness, vibrato depth and rate**: `set_source`, every
//!   control step. The plan's vibrato gestures are removed (they'd override the depth on held
//!   vowels), so the voice's vibrato is the lanes' alone: none where nothing is drawn. The glottis
//!   makes it;
//! - **articulators**: absolute "override" gestures, one every few ms, of a strength far above the
//!   plan's; their target is the plan's own blended target (from upstream's public
//!   `GestureScore::blend`) blended toward the drawn value by the curve's end fade. Neighbouring
//!   overrides' cosine ramps sum to 1, so the target follows the curve smoothly, and the articulator
//!   still moves to it with its own dynamics.

use crate::curves::{Curve, FADE};
use crate::params::{self, artic_lane};
use crate::project::VoiceSettings;
use chimera::anatomy::human::{ArticKey, BodyMix, N_ARTIC, rest_tip};
use chimera::control::articulators::artic_spec;
use chimera::control::score::{Blended, ControlKey, Gesture, GestureScore, N_CONTROL, Targets};
use chimera::math::{clamp, midi_to_hz};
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
    /// lane id → points (s from the request's 0, absolute value)
    pub curves: BTreeMap<String, Vec<[f64; 2]>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pitch_strokes: Vec<Vec<[f64; 2]>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub lane_strokes: BTreeMap<String, Vec<Vec<[f64; 2]>>>,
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
    /// the plan's own pitch (Hz; no curve, no vibrato), per frame
    pub default_f0: Vec<f32>,
    /// voicing 0..1
    pub voicing: Vec<f32>,
    /// output RMS over each frame
    pub level: Vec<f32>,
    /// articulator positions, by articulator (in `ArticKey::ALL` order)
    pub artic: Vec<Vec<f32>>,
    /// the plan's own articulator targets (no curve), per frame, by articulator
    pub default_artic: Vec<Vec<f32>>,
    /// the phonemes and their times (s from the request's 0)
    pub segments: Vec<PlannedSegment>,
    /// override gestures added for the curves
    pub overrides: usize,
}

/// The plan's blended target for one articulator at `t`, as the voice computes it with `base` as the
/// performer's posture (see upstream `ArticulatorBank::step`).
fn plan_target(score: &GestureScore, k: ArticKey, t: f64, base: f64) -> f64 {
    target_of(&score.blend(ControlKey::Artic(k), t), k, base)
}

/// The same blend from an already-computed `Blended` (one `blend_all` per frame).
fn target_of(b: &Blended, k: ArticKey, base: f64) -> f64 {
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

/// The absolute target a lane gives one articulator at `t`: the plan's own target blended toward the
/// drawn value by the curve's weight. This is what the override gestures command.
fn lane_target(score: &GestureScore, curves: &[(ArticKey, Curve)], k: ArticKey, t: f64, base: &[f64; N_ARTIC]) -> f64 {
    let plan = plan_target(score, k, t, base[k.index()]);
    let v = match active_stroke(curves, k, t) {
        Some((value, weight)) => plan + weight * (value - plan),
        None => plan,
    };
    let spec = artic_spec(k);
    clamp(v, spec.min, spec.max)
}

/// The base posture the voice blends the plan with for the tongue tip: the resting tip that follows
/// the jaw's and tongue body's targets (see `TIP_FROM`).
fn posture(score: &GestureScore, curves: &[(ArticKey, Curve)], k: ArticKey, t: f64, base: &[f64; N_ARTIC]) -> f64 {
    if !is_tip(k) {
        return base[k.index()];
    }
    let tip = rest_tip(lane_target(score, curves, ArticKey::Jaw, t, base), lane_target(score, curves, ArticKey::TbX, t, base), lane_target(score, curves, ArticKey::TbY, t, base));
    if k == ArticKey::TtX { tip.x } else { tip.y }
}

/// Override gestures for the articulator lanes (see the module docs).
fn overrides(plan: &[Gesture], curves: &[(ArticKey, Curve)], base: &[f64; N_ARTIC], end: f64, coarse: f64) -> Vec<Gesture> {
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
    let mut out = Vec::new();
    for (k, c, a, b) in spans {
        // the tip closes and releases fastest (~70 cm/s): it gets finer steps
        let step = (if is_tip(k) { TIP_STEP } else { OVERRIDE_STEP }).max(coarse);
        let n = ((b - a) / step).ceil() as usize;
        for i in 0..=n {
            let t = (a + i as f64 * step).min(b);
            let w = c.weight(t, FADE);
            if w <= 0.0 {
                continue;
            }
            let mut w = w;
            if is_tip(k) {
                let pw = score.blend(ControlKey::Artic(k), t).weight;
                if pw < TIP_FROM {
                    continue;
                }
                // ease the tip lane in as the plan starts placing the tip
                w *= smoothstep(TIP_FROM, TIP_FULL, pw);
            }
            let plan_target = plan_target(&score, k, t, posture(&score, curves, k, t, base));
            let spec = artic_spec(k);
            let target = clamp(plan_target + w * (c.value(t) - plan_target), spec.min, spec.max);
            out.push(Gesture::new(t, t, step, step, OVERRIDE_STRENGTH, Targets::default().with(k, target)));
        }
    }
    out
}

/// Override gestures for the absolute pitch curve: one F0 target every few ms. The plan's own pitch
/// gestures still apply outside the curve; the overrides' strength wins where it is drawn.
fn pitch_overrides(c: &Curve, end: f64, step: f64) -> Vec<Gesture> {
    let (a, b) = match c.span(0.0) {
        // a single point is a short blip, not an empty curve
        Some((a, b)) if b > a => (a, b),
        _ => match c.span(FADE) {
            Some(v) => v,
            None => return Vec::new(),
        },
    };
    let (a, b) = (a.max(0.0), b.min(end));
    if b < a {
        return Vec::new();
    }
    let step = step.max(1e-3);
    let n = ((b - a) / step).ceil() as usize;
    let mut out = Vec::with_capacity(n + 1);
    for i in 0..=n {
        let t = (a + i as f64 * step).min(b);
        let midi = clamp(c.value(t), 0.0, 127.0);
        // a smooth entry/exit at the ends, the usual crossfade inside
        let ramp = if i == 0 || i == n { FADE } else { step };
        out.push(Gesture::new(t, t, ramp, ramp, OVERRIDE_STRENGTH, Targets::default().with(ControlKey::F0, midi_to_hz(midi))));
    }
    out
}

/// Vibrato depth limit (cents).
const MAX_VIBRATO: f64 = 300.0;
/// Vibrato rate limits (Hz).
const DEFAULT_RATE: f64 = 4.0;
const MIN_RATE: f64 = 2.0;
const MAX_RATE: f64 = 7.0;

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

/// Prefer the stroke covering the render time to the fading endpoint of a neighbouring stroke.
fn active_stroke<K: PartialEq>(lanes: &[(K, Curve)], key: K, t: f64) -> Option<(f64, f64)> {
    lanes.iter().filter(|(id, _)| *id == key)
        .map(|(_, c)| (c, c.weight(t, FADE))).filter(|(_, w)| *w > 0.0)
        .max_by(|a, b| a.1.total_cmp(&b.1)).map(|(c, w)| (c.value(t), w))
}

/// The source settings at `t`: the voice's own, blended toward each lane's absolute value where it
/// is drawn. A curve that ends blends back into the voice's setting instead of jumping.
fn source_at(v: &VoiceSettings, lanes: &[(&'static str, Curve)], t: f64) -> SourcePatch {
    let at = |id: &str| active_stroke(lanes, id, t);
    let blend = |x: f64, w: f64, default: f64| default + w * (x - default);
    let pressure = if let Some((x, w)) = at(params::PRESSURE) {
        blend(x, w, v.pressure).max(0.0)
    } else {
        at(params::LOUDNESS).map_or(v.pressure, |(x, w)| {
            v.pressure * blend(x, w, 100.0).clamp(0.0, 200.0) / 100.0
        })
    };
    let tension = at(params::TENSION).map_or(v.tension, |(x, w)| blend(x, w, v.tension).clamp(0.0, 1.0));
    let breathiness = at(params::BREATHINESS).map_or(v.breathiness, |(x, w)| blend(x, w, v.breathiness).clamp(0.0, 1.0));
    let brightness = at(params::BRIGHTNESS).map_or(v.brightness, |(x, w)| blend(x, w, v.brightness).clamp(0.0, 1.0));
    let roughness = at(params::ROUGHNESS).map_or(v.roughness, |(x, w)| blend(x, w, v.roughness).clamp(0.0, 1.0));
    let depth = at(params::VIBRATO).map_or(0.0, |(x, w)| (w * x).clamp(0.0, MAX_VIBRATO));
    let rate = at(params::VIBRATO_RATE).map_or(DEFAULT_RATE, |(x, w)| blend(x, w, DEFAULT_RATE)).clamp(MIN_RATE, MAX_RATE);
    SourcePatch {
        pressure: Some(pressure),
        tension: Some(tension),
        breathiness: Some(breathiness),
        brightness: Some(brightness),
        roughness: Some(roughness),
        vibrato_depth: Some(depth),
        vibrato_rate: Some(rate),
        ..Default::default()
    }
}

struct Prepared {
    voice: HumanVoice,
    initial: SourcePatch,
    gestures: Vec<Gesture>,
    source_lanes: Vec<(&'static str, Curve)>,
    frames: usize,
    display: Rendered,
}

fn prepare(req: &RenderRequest) -> Prepared {
    chimera::init();
    let fs = req.fs;
    let body = BodyMix::new(req.body.female, req.body.child);
    let v = HumanVoice::new(fs, body.body(), oversample_for(fs));
    let vs = &req.voice;
    let first = req.notes.first().map_or(220.0, |n| midi_to_hz(n.midi));
    let initial = SourcePatch {
        f0: Some(first),
        voiced: Some(true),
        pressure: Some(vs.pressure),
        tension: Some(vs.tension),
        breathiness: Some(vs.breathiness),
        brightness: Some(vs.brightness),
        roughness: Some(vs.roughness),
        vibrato_depth: Some(0.0),
        vibrato_rate: Some(DEFAULT_RATE),
        ..Default::default()
    };

    let plan = if req.notes.is_empty() { Default::default() } else { plan_song(&req.notes, &SongOptions { body, bpm: req.bpm, t0: LEAD, vibrato: 0.0 }) };
    let end = plan.end + TAIL;
    // the plan's own targets, for the "default" line the editor draws under a curve
    let mut plan_score = GestureScore::new();
    plan_score.add_all(&plan.gestures);
    let rest = v.artic.target.to_array();

    let mut source_lanes: Vec<(&'static str, Curve)> = Vec::new();
    let mut artic_lanes: Vec<(ArticKey, Curve)> = Vec::new();
    let mut pitch: Vec<_> = req.pitch_strokes.iter().map(|pts| Curve::new(pts)).collect();
    let strokes = req.lane_strokes.iter().flat_map(|(id, strokes)| strokes.iter().map(move |pts| (id, pts)));
    for (id, pts) in req.curves.iter().chain(strokes) {
        let c = Curve::new(pts);
        if c.is_empty() {
            continue;
        }
        if id == params::PITCH {
            pitch.push(c);
        } else if let Some(k) = params::SOURCE_LANES.iter().find(|s| **s == id.as_str()) {
            source_lanes.push((k, c));
        } else if let Some(k) = artic_lane(id) {
            artic_lanes.push((k, c));
        }
    }
    // keep the score within its capacity, coarsening the steps if a lot is drawn
    let budget = (GestureScore::CAPACITY - plan.gestures.len()).saturating_sub(256) as f64;
    let span_len = |c: &Curve| c.span(FADE).map_or(0.0, |(a, b)| (b - a).max(0.0));
    let pitch_span = pitch.iter().map(span_len).sum::<f64>();
    let artic_total: f64 = artic_lanes.iter().map(|(_, c)| span_len(c)).sum();
    let coarse = ((pitch_span + artic_total) / budget.max(1.0)).max(0.0);
    let pitch_extra: Vec<_> = pitch.iter().flat_map(|c| pitch_overrides(c, end, OVERRIDE_STEP.max(coarse))).collect();
    let extra = overrides(&plan.gestures, &artic_lanes, &rest, end, coarse);
    let mut gestures = without_vibrato(&plan.gestures);
    gestures.extend_from_slice(&pitch_extra);
    gestures.extend_from_slice(&extra);

    let n = (fs * end).round().max(0.0) as usize;
    let mut out = Rendered {
        rate: fs / HOP as f64,
        artic: vec![Vec::new(); N_ARTIC],
        default_artic: vec![Vec::new(); N_ARTIC],
        segments: plan.segments,
        overrides: extra.len() + pitch_extra.len(),
        ..Default::default()
    };
    for pos in (HOP..=n).step_by(HOP) {
        let t = pos as f64 / fs;
        let mut b = [Blended::default(); N_CONTROL];
        plan_score.blend_all(t, &mut b);
        let pf = b[ControlKey::F0.index()];
        let plan_hz = if pf.weight > 0.0 { (first * 0.02 + pf.value * pf.weight) / (0.02 + pf.weight) } else { first };
        out.default_f0.push(plan_hz as f32);
        let plan_at = |k: ArticKey| target_of(&b[ControlKey::Artic(k).index()], k, rest[k.index()]);
        let tip = rest_tip(plan_at(ArticKey::Jaw), plan_at(ArticKey::TbX), plan_at(ArticKey::TbY));
        for (k, x) in ArticKey::ALL.iter().zip(out.default_artic.iter_mut()) {
            let target = if is_tip(*k) {
                if b[ControlKey::Artic(*k).index()].weight < TIP_FROM {
                    if *k == ArticKey::TtX { tip.x } else { tip.y }
                } else {
                    plan_at(*k)
                }
            } else {
                plan_at(*k)
            };
            x.push(target as f32);
        }
    }
    Prepared { voice: v, initial, gestures, source_lanes, frames: n, display: out }
}

/// Control data for the upstream real-time engine, without synthesizing PCM.
#[derive(Serialize)]
pub struct Preview {
    pub gestures: Vec<Gesture>,
    pub initial: SourcePatch,
    pub changes: Vec<(f64, SourcePatch)>,
    pub duration: f64,
    pub display: Rendered,
}

pub fn preview(req: &RenderRequest) -> Preview {
    let p = prepare(req);
    let mut changes = Vec::new();
    if !p.source_lanes.is_empty() {
        let mut last = None;
        for frame in (0..p.frames).step_by(CHUNK) {
            let t = frame as f64 / req.fs;
            let patch = source_at(&req.voice, &p.source_lanes, t);
            if last != Some(patch) {
                changes.push((t, patch));
                last = Some(patch);
            }
        }
    }
    Preview { initial: p.initial, gestures: p.gestures, changes, duration: p.frames as f64 / req.fs, display: p.display }
}

pub fn render(req: &RenderRequest) -> Rendered {
    let Prepared { voice: mut v, initial, gestures, source_lanes, frames: n, display: mut out } = prepare(req);
    v.set_source(&initial);
    v.schedule(&gestures);
    out.audio.resize(n, 0.0);
    let mut applied: Option<SourcePatch> = None;
    let mut acc = 0.0f64;
    let mut pos = 0;
    while pos < n {
        if !source_lanes.is_empty() {
            let patch = source_at(&req.voice, &source_lanes, pos as f64 / req.fs);
            if applied != Some(patch) {
                v.set_source(&patch);
                applied = Some(patch);
            }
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
