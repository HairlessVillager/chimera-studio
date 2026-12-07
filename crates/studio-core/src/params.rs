//! The curve lanes the editor offers. Every lane is an offset from what the plan and the voice
//! settings give (0: unchanged), like a parameter lane in a singing editor.

use chimera::anatomy::human::ArticKey;

/// Pitch deviation (cents): bends whatever the plan sings.
pub const PITCH: &str = "pitch";
/// Loudness (percent of the lung pressure, -100..+100).
pub const LOUDNESS: &str = "loudness";
/// Fold tension offset (0..1 scale).
pub const TENSION: &str = "tension";
/// Breathiness offset (0..1 scale).
pub const BREATHINESS: &str = "breathiness";
/// Brightness offset (0..1 scale).
pub const BRIGHTNESS: &str = "brightness";

/// Vibrato depth (cents, 0 and up). The plan's own vibrato is removed, so this is the only vibrato:
/// 0 sings none.
pub const VIBRATO: &str = "vibrato";
/// Vibrato rate offset (Hz) from the voice's `vibrato_rate`.
pub const VIBRATO_RATE: &str = "vibratoRate";

/// The source lanes, applied at control rate through the voice's public source settings.
pub const SOURCE_LANES: [&str; 7] = [PITCH, LOUDNESS, TENSION, BREATHINESS, BRIGHTNESS, VIBRATO, VIBRATO_RATE];

/// An articulator lane: its id is the engine's articulator name (`jaw`, `tbX`, `velum`, ...), and its
/// value is an offset added to the articulator's target, in the engine's units.
pub fn artic_lane(id: &str) -> Option<ArticKey> {
    ArticKey::from_name(id)
}

/// Whether the engine understands this lane id.
pub fn known(id: &str) -> bool {
    SOURCE_LANES.contains(&id) || artic_lane(id).is_some()
}
