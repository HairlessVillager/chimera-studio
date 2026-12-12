//! The curve lanes the editor offers. Every lane's curve holds absolute values (what the panel
//! draws); the engine uses them where they are drawn and its own plan/voice settings elsewhere.

use chimera::anatomy::human::ArticKey;

/// Absolute pitch (midi note number). Overrides the plan's pitch where drawn.
pub const PITCH: &str = "pitch";
/// Absolute lung pressure (cmH₂O).
pub const PRESSURE: &str = "pressure";
/// Legacy lung pressure as a percentage of the voice's setting.
pub const LOUDNESS: &str = "loudness";
/// Absolute fold tension (0..1).
pub const TENSION: &str = "tension";
/// Absolute breathiness (0..1).
pub const BREATHINESS: &str = "breathiness";
/// Absolute brightness (0..1).
pub const BRIGHTNESS: &str = "brightness";
/// Absolute roughness (0..1): jitter, shimmer, period doubling.
pub const ROUGHNESS: &str = "roughness";
/// Absolute vibrato depth (cents, 0 = none).
pub const VIBRATO: &str = "vibrato";
/// Absolute vibrato rate (Hz).
pub const VIBRATO_RATE: &str = "vibratoRate";

/// The source lanes, applied at control rate through the voice's public source settings.
pub const SOURCE_LANES: [&str; 8] = [PRESSURE, LOUDNESS, TENSION, BREATHINESS, BRIGHTNESS, ROUGHNESS, VIBRATO, VIBRATO_RATE];

/// An articulator lane: its id is the engine's articulator name (`jaw`, `tbX`, `velum`, ...), and its
/// value is the absolute target position, in the engine's units.
pub fn artic_lane(id: &str) -> Option<ArticKey> {
    ArticKey::from_name(id)
}

/// Whether the engine understands this lane id.
pub fn known(id: &str) -> bool {
    id == PITCH || SOURCE_LANES.contains(&id) || artic_lane(id).is_some()
}
