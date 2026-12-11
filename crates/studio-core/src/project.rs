//! The editor's project and how it splits into phrases.

use crate::curves::Curve;
use crate::lyrics::{ipa, read_phrase};
use crate::params::known;
use crate::render::{LEAD, RenderRequest, TAIL};
use chimera::anatomy::human::BodyMix;
use chimera::phonetics::mandarin::MandarinLexicon;
use chimera::phonetics::sing::SungNote;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The voice before any curve: the source settings every phrase starts from.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VoiceSettings {
    /// lung pressure (cmH₂O)
    pub pressure: f64,
    pub tension: f64,
    pub breathiness: f64,
    pub brightness: f64,
    pub roughness: f64,
}

impl Default for VoiceSettings {
    /// What upstream's `chimera render notes` sings with.
    fn default() -> Self {
        VoiceSettings { pressure: 9.0, tension: 0.55, breathiness: 0.15, brightness: 0.25, roughness: 0.1 }
    }
}

fn default_bpm() -> f64 {
    100.0
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    /// start (beats)
    pub start: f64,
    /// length (beats)
    pub len: f64,
    pub midi: f64,
    /// sung lyrics, or "-" to continue the previous vowel
    #[serde(default)]
    pub lyric: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    #[serde(default = "default_bpm")]
    pub bpm: f64,
    #[serde(default)]
    pub body: BodyMix,
    #[serde(default)]
    pub voice: VoiceSettings,
    #[serde(default)]
    pub notes: Vec<Note>,
    /// lane id → points (beat, absolute value); see `params`
    #[serde(default)]
    pub curves: BTreeMap<String, Vec<[f64; 2]>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pitch_strokes: Vec<Vec<[f64; 2]>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub lane_strokes: BTreeMap<String, Vec<Vec<[f64; 2]>>>,
    /// output sample rate (Hz)
    #[serde(default = "default_fs")]
    pub fs: f64,
}

fn default_fs() -> f64 {
    48000.0
}

/// What the editor shows on a note.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteInfo {
    pub pinyin: String,
    pub ipa: String,
    /// the phrase it is sung in (-1: not sung: no length, or covered by an earlier note)
    pub phrase: i64,
    /// the lyric could not be read; the note sings "a"
    pub unread: bool,
}

/// One phrase to render: which notes, and where its audio starts on the song's timeline.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhraseJob {
    pub notes: Vec<usize>,
    /// song time (s) of the request's time 0
    pub start: f64,
    /// song time (s) of the phrase's first and last beats (for display)
    pub from: f64,
    pub to: f64,
    pub request: RenderRequest,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum AnalysisWarning {
    UnknownLane { id: String },
    UnreadNote { note: usize, lyric: String },
}

impl std::fmt::Display for AnalysisWarning {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownLane { id } => write!(f, "unknown curve lane '{id}' ignored"),
            Self::UnreadNote { note, lyric } => write!(f, "note {note} ('{lyric}') can't be read; it sings 'a'"),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    pub phrases: Vec<PhraseJob>,
    /// per project note, in the project's order
    pub notes: Vec<NoteInfo>,
    pub warnings: Vec<AnalysisWarning>,
}

/// Split a project into phrases (at rests) and read its lyrics.
pub fn analyze(p: &Project, lex: &MandarinLexicon) -> Analysis {
    let spb = 60.0 / p.bpm.max(1.0);
    let mut warnings = Vec::new();
    for id in p.curves.keys().chain(p.lane_strokes.keys()) {
        if !known(id) {
            warnings.push(AnalysisWarning::UnknownLane { id: id.clone() });
        }
    }
    let curves: BTreeMap<&str, Curve> = p.curves.iter().filter(|(k, _)| known(k)).map(|(k, v)| (k.as_str(), Curve::new(v))).filter(|(_, c)| !c.is_empty()).collect();

    let lane_strokes: Vec<_> = p.lane_strokes.iter().filter(|(id, _)| known(id))
        .flat_map(|(id, strokes)| strokes.iter().map(move |pts| (id, Curve::new(pts)))).collect();
    let pitch_strokes: Vec<_> = p.pitch_strokes.iter().map(|points| Curve::new(points)).collect();

    // sounding notes in time order, each cut where the next begins (one voice sings one note)
    let mut order: Vec<usize> = (0..p.notes.len()).filter(|&i| p.notes[i].len > 0.0 && p.notes[i].midi.is_finite()).collect();
    order.sort_by(|&a, &b| p.notes[a].start.total_cmp(&p.notes[b].start).then(a.cmp(&b)));
    let mut sung: Vec<(usize, f64)> = Vec::new(); // (note, length in beats)
    for (k, &i) in order.iter().enumerate() {
        let n = &p.notes[i];
        let mut len = n.len;
        if let Some(&j) = order.get(k + 1) {
            len = len.min(p.notes[j].start - n.start);
        }
        if len > 1e-6 {
            sung.push((i, len));
        }
    }

    let mut infos = vec![NoteInfo { phrase: -1, ..Default::default() }; p.notes.len()];
    let mut phrases = Vec::new();
    let mut a = 0;
    while a < sung.len() {
        // a phrase runs while each note ends where the next starts
        let mut b = a;
        while b + 1 < sung.len() {
            let (i, len) = sung[b];
            if p.notes[sung[b + 1].0].start > p.notes[i].start + len + 1e-6 {
                break;
            }
            b += 1;
        }
        let idx: Vec<usize> = sung[a..=b].iter().map(|s| s.0).collect();
        let lyrics: Vec<&str> = idx.iter().map(|&i| p.notes[i].lyric.as_str()).collect();
        let readings = read_phrase(&lyrics, lex);
        let mut notes = Vec::with_capacity(idx.len());
        for (k, (r, &(i, len))) in readings.into_iter().zip(&sung[a..=b]).enumerate() {
            let phonemes = r.syllables.iter().map(ipa).collect::<Vec<_>>().join(" ");
            infos[i] = NoteInfo { pinyin: r.pinyin, ipa: phonemes, phrase: phrases.len() as i64, unread: r.fallback };
            if r.fallback {
                warnings.push(AnalysisWarning::UnreadNote { note: i + 1, lyric: lyrics[k].to_owned() });
            }
            let beats = len / r.syllables.len() as f64;
            notes.extend(r.syllables.into_iter().map(|syl| SungNote { midi: p.notes[i].midi, beats, syl }));
        }
        let from = p.notes[idx[0]].start * spb;
        let (li, llen) = sung[b];
        let to = (p.notes[li].start + llen) * spb;
        let start = from - LEAD;
        // the curves' share of this phrase, in its own time (s from the request's 0): clip the
        // absolute points to the phrase and convert beats to seconds, not resample — what is
        // drawn is a polyline, and the engine gets that same polyline
        // (the plan may run a little past the last beat: its release, a held nasal)
        let lo = start / spb;
        let hi = (to + TAIL + 0.5) / spb;
        let phrase_points = |stroke: &Curve| -> Option<Vec<[f64; 2]>> {
            let pts = stroke.clip(lo, hi)?;
            Some(pts.iter().map(|p| [p[0] * spb - start, p[1]]).collect())
        };
        let pc = curves.iter().filter_map(|(id, c)| phrase_points(c).map(|pts| (id.to_string(), pts))).collect();
        let mut phrase_lanes = BTreeMap::<String, Vec<_>>::new();
        for (id, stroke) in &lane_strokes {
            if let Some(pts) = phrase_points(stroke) {
                phrase_lanes.entry((*id).clone()).or_default().push(pts);
            }
        }
        let phrase_pitch = pitch_strokes.iter().filter_map(phrase_points).collect();
        phrases.push(PhraseJob {
            notes: idx,
            start,
            from,
            to,
            request: RenderRequest { fs: p.fs, body: p.body, bpm: p.bpm, voice: p.voice, notes, curves: pc, pitch_strokes: phrase_pitch, lane_strokes: phrase_lanes },
        });
        a = b + 1;
    }
    Analysis { phrases, notes: infos, warnings }
}
