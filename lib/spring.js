// Unit-mass springs, starting at rest at 0 and approaching 1. Velocity is /s.
export function spring(stiffness, dampingRatio, seconds) {
    const omega = Math.sqrt(stiffness);
    if (dampingRatio === 1) {
        const decay = Math.exp(-omega * seconds);
        return [1 - (1 + omega * seconds) * decay, stiffness * seconds * decay];
    }
    const damping = dampingRatio * omega;
    const frequency = omega * Math.sqrt(1 - dampingRatio ** 2);
    const decay = Math.exp(-damping * seconds);
    return [1 - decay * (Math.cos(frequency * seconds) +
        damping / frequency * Math.sin(frequency * seconds)),
    stiffness / frequency * decay * Math.sin(frequency * seconds)];
}
