import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig, Easing } from "remotion";

export type CardProps = { kind: "intro" | "outro" | "thumb"; title: string; subtitle: string; width: number; height: number; seconds: number; brand: string };

const INK = "#0b1020", PINK = "#ff4d8d", ORANGE = "#ff8a3d", WHITE = "#ffffff";

// Words land one after another on a long ease-out; the title then stays still (no looping motion).
const Words: React.FC<{ text: string; size: number; delay?: number }> = ({ text, size, delay = 0 }) => {
  const f = useCurrentFrame(), { fps } = useVideoConfig();
  const words = text.toUpperCase().split(/\s+/).filter(Boolean);
  return (
    <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: size * 0.28, padding: "0 70px" }}>
      {words.map((w, i) => {
        const p = spring({ frame: f - delay - i * 5, fps, config: { damping: 200 } });
        return (
          <span key={i} style={{ fontFamily: "Inter, sans-serif", fontWeight: 900, fontSize: size, lineHeight: 1.02, color: i === words.length - 1 ? ORANGE : WHITE,
            opacity: p, transform: `translateY(${(1 - p) * 60}px)`, filter: `blur(${(1 - p) * 10}px)` }}>{w}</span>
        );
      })}
    </div>
  );
};

export const Card: React.FC<CardProps> = ({ kind, title, subtitle, width, height, brand }) => {
  const f = useCurrentFrame();
  const vertical = height > width;
  const size = Math.round((vertical ? width : height) * (kind === "thumb" ? 0.125 : 0.105));
  const bar = interpolate(f, [8, 26], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.cubic) });
  const tag = interpolate(f, [0, 14], [0, 1], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ background: `radial-gradient(900px 900px at 15% 10%, #2a1a4a 0%, transparent 60%), radial-gradient(900px 900px at 90% 90%, #4a1a2e 0%, transparent 60%), ${INK}`, justifyContent: "center", alignItems: "center" }}>
      <div style={{ position: "absolute", top: height * 0.08, fontFamily: "Inter, sans-serif", fontWeight: 800, letterSpacing: 6, color: PINK, fontSize: size * 0.32, opacity: tag }}>{brand}</div>
      {kind === "outro" ? (
        <div style={{ textAlign: "center" }}>
          <Words text={title || "FOLLOW FOR MORE"} size={size} />
          {subtitle ? <div style={{ marginTop: 36, fontFamily: "Inter, sans-serif", fontWeight: 600, fontSize: size * 0.36, color: "#c9cdf2", opacity: interpolate(f, [14, 30], [0, 1], { extrapolateRight: "clamp" }) }}>{subtitle}</div> : null}
        </div>
      ) : (
        <Words text={title} size={size} />
      )}
      <div style={{ position: "absolute", top: height * 0.5 + size * (kind === "thumb" ? 2.2 : 1.6), width: width * 0.34, height: 10, borderRadius: 5, background: `linear-gradient(90deg, ${PINK}, ${ORANGE})`, transform: `scaleX(${bar})`, transformOrigin: "left" }} />
    </AbsoluteFill>
  );
};
