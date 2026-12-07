use std::io::Read;
use studio_core::MandarinLexicon;

/// Upstream's Mandarin lexicon (the same file the web app serves).
pub fn lexicon() -> MandarinLexicon {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../chimera-vocal-synth/public/data/mandarin.txt.gz");
    let gz = std::fs::read(path).expect("upstream's mandarin.txt.gz");
    let mut text = String::new();
    flate2::read::GzDecoder::new(&gz[..]).read_to_string(&mut text).unwrap();
    let mut lex = MandarinLexicon::new();
    lex.load(&text);
    lex
}

