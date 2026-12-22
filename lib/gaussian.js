// Gaussian half-plane coverage at a signed distance z in standard deviations.
export function gaussianTail(z) {
    const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
    const tail = 0.5 * t * (((((1.061405429 * t - 1.453152027) * t) +
        1.421413741) * t - 0.284496736) * t + 0.254829592) * Math.exp(-z * z / 2);
    return z < 0 ? 1 - tail : tail;
}
