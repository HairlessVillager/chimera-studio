//! Read note lyrics through CHIMERA's language front ends.

use std::io::Read;
use std::sync::LazyLock;
use chimera::phonetics::english::EnglishG2P;
use chimera::phonetics::japanese::{Japanese, is_kana, word_syllables};
use chimera::phonetics::russian::Russian;
use chimera::phonetics::Syllable;
use chimera::phonetics::mandarin::{Mandarin, MandarinLexicon, Pinyin, is_han, pinyin_syllable};
use chimera::phonetics::syllables::{English, read_lyrics};

/// A note's lyric that continues the previous note's vowel (a melisma).
pub fn is_continuation(lyric: &str) -> bool {
    matches!(lyric.trim(), "-" | "~" | "～" | "ー" | "—" | "+")
}

/// What a note with no readable lyric sings.
const FALLBACK: &str = "a5";

/// A note's reading: the syllable it sings, and its pinyin when known (for display).
#[derive(Clone, Debug)]
pub struct Reading {
    pub syllables: Vec<Syllable>,
    pub pinyin: String,
    /// the lyric could not be read and the note sings [`FALLBACK`]
    pub fallback: bool,
}

static ENGLISH: LazyLock<EnglishG2P> = LazyLock::new(|| {
    let bytes = include_bytes!("../../../chimera-vocal-synth/public/data/cmudict.txt.gz");
    let mut text = String::new();
    flate2::read::GzDecoder::new(&bytes[..]).read_to_string(&mut text).expect("bundled CMUdict");
    let mut dict = EnglishG2P::new();
    dict.load_dict(&text);
    dict
});

fn read(text: &str, lex: &MandarinLexicon) -> Vec<Syllable> {
    read_lyrics(text, &[&Pinyin, &English(&*ENGLISH), &Russian, &Japanese, &Mandarin(lex)])
}

fn all_han(s: &str) -> bool {
    !s.is_empty() && s.chars().all(is_han)
}

fn fallback(text: &str) -> Syllable {
    pinyin_syllable(FALLBACK, text).expect("the fallback is a valid pinyin syllable")
}

fn read_note(lyric: &str, lex: &MandarinLexicon) -> Reading {
    let mut syllables = read(lyric, lex);
    let unread = syllables.is_empty();
    let pinyin = if unread {
        syllables.push(fallback(lyric));
        String::new()
    } else if all_han(lyric) {
        lex.read(lyric).join(" ")
    } else {
        lyric.to_owned()
    };
    Reading { syllables, pinyin, fallback: unread }
}

/// Read kana across score notes so that っ, ん and long vowels see their neighbours.
fn kana_readings(run: &[&str]) -> Option<Vec<Reading>> {
    let joined: String = run.iter().map(|l| l.trim()).collect();
    let mut syllables = word_syllables(&joined).into_iter();
    let mut readings = Vec::with_capacity(run.len());
    for lyric in run.iter().map(|l| l.trim()) {
        let mut rest = lyric;
        let mut group = Vec::new();
        while !rest.is_empty() {
            let s = syllables.next()?;
            rest = rest.strip_prefix(&s.text)?;
            group.push(s);
        }
        readings.push(Reading { syllables: group, pinyin: lyric.into(), fallback: false });
    }
    syllables.next().is_none().then_some(readings)
}

/// Read adjacent Han characters together for polyphonic words and tone sandhi.
/// Keep syllables grouped by score note, including words with multiple syllables.
pub fn read_phrase(lyrics: &[&str], lex: &MandarinLexicon) -> Vec<Reading> {
    let mut out: Vec<Reading> = Vec::with_capacity(lyrics.len());
    let single_han = |s: &str| all_han(s) && s.chars().count() == 1;
    let mut i = 0;
    while i < lyrics.len() {
        let lyric = lyrics[i].trim();
        if single_han(lyric) {
            let run: String = lyrics[i..].iter().map(|l| l.trim()).take_while(|l| single_han(l)).collect();
            let count = run.chars().count();
            let syllables = read(&run, lex);
            let pinyin = lex.read(&run);
            if syllables.len() == count && pinyin.len() == count {
                out.extend(syllables.into_iter().zip(pinyin).map(|(s, pinyin)| Reading {
                    syllables: vec![s], pinyin, fallback: false,
                }));
            } else {
                out.extend(lyrics[i..i + count].iter().map(|l| read_note(l.trim(), lex)));
            }
            i += count;
            continue;
        }
        if lyric.chars().next().is_some_and(is_kana) {
            let count = lyrics[i..].iter().take_while(|l| {
                let l = l.trim();
                !l.is_empty() && l.chars().all(|c| is_kana(c) || matches!(c, 'ー' | 'ｰ' | 'ﾞ' | 'ﾟ'))
            }).count();
            if count > 1 {
                let run = &lyrics[i..i + count];
                if let Some(readings) = kana_readings(run) {
                    out.extend(readings);
                    i += count;
                    continue;
                }
            }
        }
        if is_continuation(lyric) {
            let syl = match out.last().and_then(|r| r.syllables.last()) {
                Some(prev) => Syllable {
                    text: "-".into(), nucleus: prev.nucleus.clone(), melisma: Some(true),
                    word_end: prev.word_end, offglide_share: prev.offglide_share, ..Default::default()
                },
                None => fallback("-"),
            };
            out.push(Reading { syllables: vec![syl], pinyin: "-".into(), fallback: false });
        } else {
            out.push(read_note(lyric, lex));
        }
        i += 1;
    }
    for s in out.iter_mut().flat_map(|r| &mut r.syllables) {
        s.phrase_end = false;
    }
    if let Some(last) = out.last_mut().and_then(|r| r.syllables.last_mut()) {
        last.phrase_end = true;
        last.word_end = true;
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
