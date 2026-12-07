//! `cargo run --release -p studio-core --example render -- project.json out.wav`: sing a project
//! natively, as the web app does (phrase by phrase, mixed), and print how long it took.

use std::io::Read;
use std::time::Instant;
use studio_core::{MandarinLexicon, Project, analyze, mix, render};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (input, out) = (args.get(1).expect("project.json"), args.get(2).expect("out.wav"));
    let gz = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../chimera-vocal-synth/public/data/mandarin.txt.gz")).expect("upstream lexicon");
    let mut text = String::new();
    flate2::read::GzDecoder::new(&gz[..]).read_to_string(&mut text).unwrap();
    let mut lex = MandarinLexicon::new();
    lex.load(&text);
    let p: Project = serde_json::from_str(&std::fs::read_to_string(input).unwrap()).unwrap();
    let a = analyze(&p, &lex);
    for w in &a.warnings {
        eprintln!("warning: {w}");
    }
    let readings: Vec<String> = a.notes.iter().map(|n| format!("{}[{}]", n.pinyin, n.ipa)).collect();
    println!("{}", readings.join(" "));
    let t = Instant::now();
    let parts: Vec<(f64, Vec<f32>)> = a.phrases.iter().map(|ph| (ph.start, render(&ph.request).audio)).collect();
    let secs = t.elapsed().as_secs_f64();
    let origin = parts.iter().map(|p| p.0).fold(0.0f64, f64::min);
    let refs: Vec<(f64, &[f32])> = parts.iter().map(|(s, a)| (*s, &a[..])).collect();
    let y = mix(p.fs, origin, &refs);
    let dur = y.len() as f64 / p.fs;
    write_wav(out, p.fs as u32, &y);
    let peak = y.iter().fold(0.0f32, |m, x| m.max(x.abs()));
    println!("{out}: {dur:.1} s, {} phrases, peak {peak:.2}, rendered in {secs:.1} s ({:.1}x real time, one thread)", a.phrases.len(), dur / secs);
}

fn write_wav(path: &str, fs: u32, x: &[f32]) {
    let data = (2 * x.len()) as u32;
    let mut b = Vec::with_capacity(44 + data as usize);
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + data).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&16u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&fs.to_le_bytes());
    b.extend_from_slice(&(fs * 2).to_le_bytes());
    b.extend_from_slice(&2u16.to_le_bytes());
    b.extend_from_slice(&16u16.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&data.to_le_bytes());
    for s in x {
        b.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    std::fs::write(path, b).unwrap();
}
