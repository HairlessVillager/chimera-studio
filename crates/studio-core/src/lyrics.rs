//! Lyrics on notes → sung syllables, one per note, through upstream's front ends (Mandarin characters
//! and toned pinyin for now; another language is another front end in [`front_ends`]).
//!
//! A phrase's lyrics are read together, so readings that depend on the words around a character
//! (银行 yin2 hang2, third-tone sandhi) come out as in running text. When that doesn't give one
//! syllable per note (an erhua 儿 joins the syllable before it, a word no front end reads), each
//! note is read on its own instead.

use chimera::phonetics::Syllable;
use chimera::phonetics::mandarin::{Mandarin, MandarinLexicon, Pinyin, is_han, pinyin_syllable};
use chimera::phonetics::syllables::{FrontEnd, read_lyrics};

/// A note's lyric that continues the previous note's vowel (a melisma).
pub fn is_continuation(lyric: &str) -> bool {
    matches!(lyric.trim(), "-" | "~" | "～" | "ー" | "—" | "+")
}

/// What a note with no readable lyric sings.
const FALLBACK: &str = "a5";

/// A note's reading: the syllable it sings, and its pinyin when known (for display).
#[derive(Clone, Debug)]
pub struct Reading {
    pub syl: Syllable,
    pub pinyin: String,
    /// the lyric could not be read and the note sings [`FALLBACK`]
    pub fallback: bool,
}

fn front_ends(lex: &MandarinLexicon) -> [Box<dyn FrontEnd + '_>; 2] {
    [Box::new(Pinyin), Box::new(Mandarin(lex))]
}

fn read(text: &str, lex: &MandarinLexicon) -> Vec<Syllable> {
    let fe = front_ends(lex);
    let refs: Vec<&dyn FrontEnd> = fe.iter().map(|b| b.as_ref()).collect();
    read_lyrics(text, &refs)
}

fn all_han(s: &str) -> bool {
    !s.is_empty() && s.chars().all(is_han)
}

fn fallback(text: &str) -> Syllable {
    pinyin_syllable(FALLBACK, text).expect("the fallback is a valid pinyin syllable")
}

/// Pinyin of a lyric as typed (numbers or marks) or of a Han run read with the lexicon.
fn pinyins(run: &[&str], lex: &MandarinLexicon) -> Option<Vec<String>> {
    if run.iter().all(|l| all_han(l) && l.chars().count() == 1) {
        let joined: String = run.concat();
        let p = lex.read(&joined);
        return (p.len() == run.len()).then_some(p);
    }
    None
}

/// Read one phrase's lyrics: one [`Reading`] per lyric.
pub fn read_phrase(lyrics: &[&str], lex: &MandarinLexicon) -> Vec<Reading> {
    let mut out: Vec<Reading> = Vec::with_capacity(lyrics.len());
    let mut i = 0;
    while i < lyrics.len() {
        if is_continuation(lyrics[i]) {
            let syl = match out.last() {
                Some(prev) => Syllable {
                    text: "-".into(),
                    onset: vec![],
                    nucleus: prev.syl.nucleus.clone(),
                    coda: vec![],
                    melisma: Some(true),
                    word_end: prev.syl.word_end,
                    offglide_share: prev.syl.offglide_share,
                    ..Default::default()
                },
                None => fallback("-"),
            };
            out.push(Reading { syl, pinyin: "-".into(), fallback: false });
            i += 1;
            continue;
        }
        // a run of notes with words, up to the next continuation
        let mut j = i;
        while j < lyrics.len() && !is_continuation(lyrics[j]) {
            j += 1;
        }
        let run: Vec<&str> = lyrics[i..j].iter().map(|l| l.trim()).collect();
        let mut text = String::new();
        for (k, l) in run.iter().enumerate() {
            // Han characters run together (so phrases are found across notes); anything else is
            // its own word
            if k > 0 && !(all_han(l) && all_han(run[k - 1])) {
                text.push(' ');
            }
            text.push_str(l);
        }
        let together = read(&text, lex);
        let py = pinyins(&run, lex);
        if together.len() == run.len() {
            for (k, syl) in together.into_iter().enumerate() {
                let pinyin = py.as_ref().map_or_else(|| run[k].to_string(), |p| p[k].clone());
                out.push(Reading { syl, pinyin, fallback: false });
            }
        } else {
            for l in &run {
                let mut one = read(l, lex);
                let fallback_used = one.is_empty();
                let syl = if fallback_used { fallback(l) } else { one.swap_remove(0) };
                let pinyin = if fallback_used { String::new() } else { pinyins(&[l], lex).map_or_else(|| l.to_string(), |mut p| p.remove(0)) };
                out.push(Reading { syl, pinyin, fallback: fallback_used });
            }
        }
        i = j;
    }
    // the phrase ends at its last note, and nowhere before (a breath comes from a rest)
    for r in out.iter_mut() {
        r.syl.phrase_end = false;
    }
    if let Some(last) = out.last_mut() {
        last.syl.phrase_end = true;
        last.syl.word_end = true;
    }
    out
}

/// A syllable as IPA, for display: onset, nucleus, coda.
pub fn ipa(s: &Syllable) -> String {
    let mut t = String::new();
    for seg in s.onset.iter().chain(std::iter::once(&s.nucleus)).chain(s.coda.iter()) {
        t.push_str(&seg.ipa);
    }
    t
}
