// Modified locally to expose full-utterance token timing.
use std::rc::Rc;

use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

use crate::recognize::{self, Mode, Model, Options};
use crate::search::Search;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = performance)]
    fn now() -> f64;

    #[wasm_bindgen(js_name = String)]
    type JsString;
    #[wasm_bindgen(method, js_class = "String")]
    fn normalize(this: &JsString, form: &str) -> String;
}

#[wasm_bindgen]
pub fn wasm_memory() -> JsValue {
    wasm_bindgen::memory()
}

#[wasm_bindgen]
pub fn reserve(length: usize) -> Result<usize, JsError> {
    chibi_core::memory::reserve(length).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen]
pub fn heap() -> Vec<f64> {
    let (live, peak) = chibi_core::memory::heap();
    vec![live as f64, peak as f64]
}

#[wasm_bindgen]
pub fn reset_peak() {
    chibi_core::memory::reset_peak();
}

fn nfkc(text: &str) -> String {
    JsValue::from_str(text).unchecked_ref::<JsString>().normalize("NFKC")
}

/// One value that is not a number would stay in a stream's state, and every later text would be wrong.
fn finite(samples: &[f32]) -> Result<&[f32], JsError> {
    if samples.iter().all(|s| s.is_finite()) { Ok(samples) } else { Err(JsError::new("the samples are not all finite numbers")) }
}

/// The settings of `recognize` and `stream`; the model file gives those left out. `beam` is the hypotheses kept, 1 for
/// greedy search; `words` are those to prefer, each character of one adding `word_score`; `fillers` writes えー、 and the like.
#[wasm_bindgen]
pub struct Recognizer {
    model: Rc<Model<'static>>,
}

impl Recognizer {
    fn search(&self, mode: Mode, options: &Options) -> Result<Search, JsError> {
        self.model.search(mode, options, &nfkc).map_err(|e| JsError::new(&e))
    }
}

#[wasm_bindgen]
impl Recognizer {
    /// The model in the GGUF file written where `reserve` pointed.
    pub fn from_reserved() -> Result<Recognizer, JsError> {
        let bytes = chibi_core::memory::take_reserved().ok_or_else(|| JsError::new("call reserve first"))?;
        let file = chibi_core::gguf::read(bytes).map_err(|e| JsError::new(&e))?;
        let model = Model::new(&file).map_err(|e| JsError::new(&e))?;
        Ok(Recognizer { model: Rc::new(model) })
    }

    /// 16 kHz audio in -1..1, a whole utterance -> {text, tokens, time, events, indices} as JSON, `time` the milliseconds of each stage.
    pub fn recognize(&self, samples: &[f32], beam: Option<usize>, blank_penalty: Option<f32>, words: Vec<String>,
                     word_score: Option<f64>, fillers: Option<bool>) -> Result<String, JsError> {
        let options = Options { beam, blank_penalty, words, word_score, fillers };
        let (tokens, time, events) = self.model.timed(finite(samples)?, self.search(Mode::Full, &options)?, &|| now())
            .map_err(|e| JsError::new(&e))?;
        let time = serde_json::json!({ "frontend": time.frontend, "encoder": time.encoder, "search": time.search });
        let c = &self.model.config;
        let shown = tokens.iter().map(|&t| c.tokens[t as usize].as_str());
        let mut indices = Vec::new();
        let text = if fillers.unwrap_or(c.write_fillers) {
            for (i, s) in shown.clone().enumerate() {
                indices.extend(s.chars().map(|_| i));
            }
            shown.collect()
        } else {
            // filter replaces each filler token by one byte before removing spelled fillers.
            let mut owner = Vec::new();
            for (i, s) in shown.clone().enumerate() {
                let n = if c.fillers.iter().any(|f| f == s) { 1 } else { s.len() };
                owner.extend(std::iter::repeat_n(i, n));
            }
            crate::fillers::filter(shown, &c.fillers, &c.filler_before, |at| indices.push(owner[at]))
        };
        Ok(serde_json::json!({ "text": text, "tokens": tokens, "time": time, "events": events, "indices": indices }).to_string())
    }

    /// A Stream for one utterance or one session. It keeps its Recognizer's model.
    pub fn stream(&self, beam: Option<usize>, blank_penalty: Option<f32>, words: Vec<String>, word_score: Option<f64>,
                  fillers: Option<bool>) -> Result<Stream, JsError> {
        let options = Options { beam, blank_penalty, words, word_score, fillers };
        Ok(Stream { stream: self.model.stream(self.search(Mode::Stream, &options)?, fillers) })
    }

    pub fn kinds(&self) -> String {
        serde_json::to_string(&self.model.kinds).unwrap_or_default()
    }
}

/// Audio recognized as it arrives.
#[wasm_bindgen]
pub struct Stream {
    stream: recognize::Stream<'static>,
}

#[wasm_bindgen]
impl Stream {
    /// More 16 kHz audio in -1..1, in pieces of any length -> the text so far after each chunk that it completes.
    pub fn accept(&mut self, samples: &[f32]) -> Result<Vec<String>, JsError> {
        self.stream.accept(finite(samples)?, &mut |_, _| ()).map_err(|e| JsError::new(&e))
    }

    /// The end of the audio -> its text.
    pub fn finish(&mut self) -> Result<String, JsError> {
        self.stream.finish(&mut |_, _| ()).map_err(|e| JsError::new(&e))
    }

    /// The text so far.
    pub fn text(&self) -> String {
        self.stream.text()
    }

    pub fn tokens(&self) -> Vec<u32> {
        self.stream.tokens().to_vec()
    }
}
