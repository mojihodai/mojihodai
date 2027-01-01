//! Silero VAD と時刻付き chibi-asr-v2 を同じ WASM に公開する。
extern crate alloc;

mod kernels;
mod onnx;
mod vad;

#[cfg(target_arch = "wasm32")]
pub use chibi_asr_v2;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct Detector(vad::Vad);

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl Detector {
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(constructor))]
    pub fn new(bytes: &[u8]) -> Result<Self, String> {
        Ok(Self(vad::Vad::from_onnx(bytes)?))
    }

    // 末尾は 40 ms の倍数まで無音。塊ごとに状態をリセットする。
    pub fn flags(&self, samples: &[f32]) -> Vec<u8> {
        let mut state = vad::VadState::new();
        let mut on = false;
        let mut pos = 0;
        let mut flags = Vec::with_capacity(samples.len().div_ceil(640));
        for i in 1..=samples.len().div_ceil(640) {
            while pos + vad::CHUNK <= i * 640 {
                let mut tail = [0.0; vad::CHUNK];
                let chunk = if pos + vad::CHUNK <= samples.len() {
                    &samples[pos..pos + vad::CHUNK]
                } else {
                    if pos < samples.len() {
                        tail[..samples.len() - pos].copy_from_slice(&samples[pos..]);
                    }
                    &tail
                };
                let p = self.0.chunk(&mut state, chunk);
                on = p > 0.5 || (on && p > 0.35);
                pos += vad::CHUNK;
            }
            flags.push(on as u8);
        }
        flags
    }
}
