//! Modified from tinyasr. Only the float kernels for Silero VAD are used.
const NR: usize = 16;
const MR: usize = 3;

/// Right-hand matrix packed into panels of NR output columns, k-major inside a panel, so the
/// micro-kernel reads NR contiguous weights per k step (outer-product form, no reductions).
pub struct Packed {
    pub n: usize,
    pub k: usize,
    data: Vec<f32>, // ceil(n / NR) panels x k x NR, zero-padded
}

impl Packed {
    /// From b (n x k): row j holds the weights of output column j (PyTorch Linear layout).
    pub fn from_rows(b: &[f32], n: usize, k: usize) -> Packed {
        let mut data = vec![0.0; n.div_ceil(NR) * k * NR];
        for j in 0..n {
            let (panel, l) = (j / NR, j % NR);
            for (p, v) in b[j * k..(j + 1) * k].iter().enumerate() {
                data[(panel * k + p) * NR + l] = *v;
            }
        }
        Packed { n, k, data }
    }
    fn panel(&self, i: usize) -> &[f32] {
        &self.data[i * self.k * NR..(i + 1) * self.k * NR]
    }
}

/// out (m x n) = a (m x k) * B (+ bias per column).
pub fn gemm(a: &[f32], m: usize, b: &Packed, bias: Option<&[f32]>) -> Vec<f32> {
    let (n, k) = (b.n, b.k);
    assert!(a.len() >= m * k);
    let mut out = vec![0.0; m * n]; // every value is written

    for jp in 0..n.div_ceil(NR) {
        let j = jp * NR;
        let cols = NR.min(n - j);
        let mut init = [0.0; NR];
        if let Some(bias) = bias {
            init[..cols].copy_from_slice(&bias[j..j + cols]);
        }
        rows(&a[..m * k], k, b.panel(jp), &init, &mut out[j..], n, cols);
    }
    out
}

#[inline(never)]
fn rows(a: &[f32], k: usize, panel: &[f32], init: &[f32; NR], out: &mut [f32], stride: usize, cols: usize) {
    let m = a.len() / k;
    #[cfg(not(target_arch = "wasm32"))]
    let mut tile = [[0f32; NR]; MR];
    let mut i = 0;
    while i < m {
        let rows = MR.min(m - i);
        #[cfg(target_arch = "wasm32")]
        {
            if cols == NR {
                let a_slice = &a[i * k..(i + rows) * k];
                let o_slice = &mut out[i * stride..];
                match rows {
                    3 => kernel_store::<3>(a_slice, k, panel, init, o_slice, stride),
                    2 => kernel_store::<2>(a_slice, k, panel, init, o_slice, stride),
                    _ => kernel_store::<1>(a_slice, k, panel, init, o_slice, stride),
                }
                i += rows;
                continue;
            }
            for r in 0..rows {
                let mut one = [[0f32; NR]; 1];
                kernel::<1>(&a[(i + r) * k..(i + r + 1) * k], k, panel, init, &mut one);
                out[(i + r) * stride..(i + r) * stride + cols].copy_from_slice(&one[0][..cols]);
            }
            i += rows;
            continue;
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            if rows == MR {
                kernel::<MR>(&a[i * k..(i + MR) * k], k, panel, init, &mut tile);
            } else {
                for r in 0..rows {
                    let mut one = [[0f32; NR]; 1];
                    kernel::<1>(&a[(i + r) * k..(i + r + 1) * k], k, panel, init, &mut one);
                    tile[r] = one[0];
                }
            }
            for r in 0..rows {
                out[(i + r) * stride..(i + r) * stride + cols].copy_from_slice(&tile[r][..cols]);
            }
            i += rows;
        }
    }
}

/// WASM SIMD128 f32 micro-kernel storing directly to `out` with row stride `stride` (no stack round-trip).
#[cfg(target_arch = "wasm32")]
#[inline(always)]
#[allow(unsafe_code)]
fn kernel_store<const R: usize>(a: &[f32], k: usize, panel: &[f32], init: &[f32; NR], out: &mut [f32], stride: usize) {
    use core::arch::wasm32::*;
    assert!(a.len() >= R * k && panel.len() >= k * NR && (R == 0 || (R - 1) * stride + NR <= out.len()));
    // SAFETY: simd128 is enabled; slice lengths and output stride bounds are asserted above.
    unsafe {
        let i0 = v128_load(init.as_ptr() as *const v128);
        let i1 = v128_load(init.as_ptr().add(4) as *const v128);
        let i2 = v128_load(init.as_ptr().add(8) as *const v128);
        let i3 = v128_load(init.as_ptr().add(12) as *const v128);
        let mut acc = [[i0, i1, i2, i3]; R];
        let bp0 = panel.as_ptr();
        let ap0 = a.as_ptr();
        for p in 0..k {
            let bp = bp0.add(p * NR);
            let b0 = v128_load(bp as *const v128);
            let b1 = v128_load(bp.add(4) as *const v128);
            let b2 = v128_load(bp.add(8) as *const v128);
            let b3 = v128_load(bp.add(12) as *const v128);
            for r in 0..R {
                let x = f32x4_splat(*ap0.add(r * k + p));
                acc[r][0] = fmadd(x, b0, acc[r][0]);
                acc[r][1] = fmadd(x, b1, acc[r][1]);
                acc[r][2] = fmadd(x, b2, acc[r][2]);
                acc[r][3] = fmadd(x, b3, acc[r][3]);
            }
        }
        let op0 = out.as_mut_ptr();
        for r in 0..R {
            let op = op0.add(r * stride);
            v128_store(op as *mut v128, acc[r][0]);
            v128_store(op.add(4) as *mut v128, acc[r][1]);
            v128_store(op.add(8) as *mut v128, acc[r][2]);
            v128_store(op.add(12) as *mut v128, acc[r][3]);
        }
    }
}

/// WASM SIMD128 f32 micro-kernel: R rows x 16 columns.
#[cfg(target_arch = "wasm32")]
#[inline(always)]
#[allow(unsafe_code)]
fn kernel<const R: usize>(a: &[f32], k: usize, panel: &[f32], init: &[f32; NR], out: &mut [[f32; NR]; R]) {
    use core::arch::wasm32::*;
    assert!(a.len() >= R * k && panel.len() >= k * NR);
    // SAFETY: simd128 is enabled; slice lengths are asserted above.
    unsafe {
        let i0 = v128_load(init.as_ptr() as *const v128);
        let i1 = v128_load(init.as_ptr().add(4) as *const v128);
        let i2 = v128_load(init.as_ptr().add(8) as *const v128);
        let i3 = v128_load(init.as_ptr().add(12) as *const v128);
        let mut acc = [[i0, i1, i2, i3]; R];
        let bp0 = panel.as_ptr();
        let ap0 = a.as_ptr();
        for p in 0..k {
            let bp = bp0.add(p * NR);
            let b0 = v128_load(bp as *const v128);
            let b1 = v128_load(bp.add(4) as *const v128);
            let b2 = v128_load(bp.add(8) as *const v128);
            let b3 = v128_load(bp.add(12) as *const v128);
            for r in 0..R {
                let x = f32x4_splat(*ap0.add(r * k + p));
                acc[r][0] = fmadd(x, b0, acc[r][0]);
                acc[r][1] = fmadd(x, b1, acc[r][1]);
                acc[r][2] = fmadd(x, b2, acc[r][2]);
                acc[r][3] = fmadd(x, b3, acc[r][3]);
            }
        }
        for r in 0..R {
            let op = out[r].as_mut_ptr();
            v128_store(op as *mut v128, acc[r][0]);
            v128_store(op.add(4) as *mut v128, acc[r][1]);
            v128_store(op.add(8) as *mut v128, acc[r][2]);
            v128_store(op.add(12) as *mut v128, acc[r][3]);
        }
    }
}

/// out = init + rows(a) x panel, for R rows of `a` (each k long) and one panel of NR columns.
#[cfg(not(target_arch = "wasm32"))]
#[inline(always)]
fn kernel<const R: usize>(a: &[f32], k: usize, panel: &[f32], init: &[f32; NR], out: &mut [[f32; NR]; R]) {
    let rows: [&[f32]; R] = core::array::from_fn(|r| &a[r * k..(r + 1) * k]);
    let mut acc = [*init; R];
    for (p, b) in panel[..k * NR].chunks_exact(NR).enumerate() {
        for r in 0..R {
            let x = rows[r][p];
            for l in 0..NR {
                acc[r][l] += x * b[l];
            }
        }
    }
    *out = acc;
}
/// exp for x <= ~88 via 2^x = 2^i * 2^f with a degree-5 polynomial (rel. err ~2e-7).
/// Branch-free so loops over it vectorize, unlike the libm call.
#[inline(always)]
#[allow(clippy::approx_constant)] // polynomial coefficients, not ln 2
pub fn exp(x: f32) -> f32 {
    let t = (x * core::f32::consts::LOG2_E).clamp(-126.0, 126.0);
    #[cfg(not(target_arch = "x86_64"))]
    let i = t.floor();
    // floor without SSE4.1 (a libm call): t rounded to an integer by adding and taking away 1.5 * 2^23 (exact for
    // |t| < 2^22), one less if that rounded up; the same bits (for t = -0, f below is the same 0)
    #[cfg(target_arch = "x86_64")]
    let i = {
        let r = (t + 12_582_912.0) - 12_582_912.0;
        if r > t { r - 1.0 } else { r }
    };
    let f = t - i;
    let p = 1.0 + f * (0.693_147_2 + f * (0.240_226_5 + f * (0.055_504_11 + f * (0.009_618_129 + f * 0.001_333_355))));
    // 2^i: the biased exponent i + 127 (an integer in 1..=253) read off the mantissa of i + 127 + 2^23, which is exact;
    // the same bits as `(i as i32 + 127) << 23`, but a saturating float -> int cast does not vectorize
    f32::from_bits(((i + 127.0 + 8_388_608.0).to_bits() - 0x4b00_0000) << 23) * p
}


#[inline(always)]
pub fn sigmoid(x: f32) -> f32 {
    1.0 / (1.0 + exp(-x))
}

#[inline(always)]
pub fn tanh(x: f32) -> f32 {
    1.0 - 2.0 / (exp(2.0 * x) + 1.0)
}

#[cfg(target_arch = "wasm32")]
#[inline(always)]
fn fmadd(a: core::arch::wasm32::v128, b: core::arch::wasm32::v128, c: core::arch::wasm32::v128) -> core::arch::wasm32::v128 {
    use core::arch::wasm32::*;
    f32x4_add(f32x4_mul(a, b), c)
}
