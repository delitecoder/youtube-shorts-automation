import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig, Easing } from "remotion";

export type CardProps = { kind: "intro" | "outro" | "thumb"; title: string; subtitle: string; width: number; height: number; seconds: number; brand: string };

const PAPER = "#f8f4ed", INK = "#1d1d22", PINK = "#7a7a84", ORANGE = "#e2603f", WHITE = INK;   // light paper look (rules.md section 12)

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
  const size = Math.round((vertical ? width : height) * (kind === "thumb" ? (vertical ? 0.125 : 0.2) : 0.105));
  const bar = interpolate(f, [8, 26], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.cubic) });
  const tag = interpolate(f, [0, 14], [0, 1], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ paddingBottom: kind === "thumb" && subtitle ? height * 0.12 : 0, background: `radial-gradient(1000px 900px at 15% 8%, #f7e8dc 0%, transparent 62%), radial-gradient(900px 900px at 92% 92%, #f4dccf 0%, transparent 62%), ${PAPER}`, justifyContent: "center", alignItems: "center" }}>
      <div style={{ position: "absolute", top: height * 0.08, fontFamily: "Inter, sans-serif", fontWeight: 800, letterSpacing: 6, color: PINK, fontSize: size * 0.32, opacity: tag }}>{brand}</div>
      {kind === "thumb" && subtitle ? (
        <div style={{ position: "absolute", bottom: height * 0.07, fontFamily: "'DejaVu Sans Mono', monospace", fontWeight: 700, fontSize: size * 0.42, color: INK,
          background: "#fff", padding: `${size * 0.12}px ${size * 0.3}px`, borderRadius: size * 0.2, border: `4px solid ${ORANGE}`, boxShadow: "0 12px 30px rgba(60,40,20,.15)" }}>{subtitle}</div>
      ) : null}
      {kind === "outro" ? (
        <div style={{ textAlign: "center" }}>
          <Words text={title || "FOLLOW FOR MORE"} size={size} />
          {subtitle ? <div style={{ marginTop: 36, fontFamily: "Inter, sans-serif", fontWeight: 600, fontSize: size * 0.36, color: "#4a4a52", opacity: interpolate(f, [14, 30], [0, 1], { extrapolateRight: "clamp" }) }}>{subtitle}</div> : null}
        </div>
      ) : (
        <Words text={title} size={size} />
      )}
      {kind === "thumb" ? null : <div style={{ position: "absolute", top: height * 0.5 + size * 1.6, width: width * 0.34, height: 10, borderRadius: 5, background: ORANGE, transform: `scaleX(${bar})`, transformOrigin: "left" }} />}
    </AbsoluteFill>
  );
};
